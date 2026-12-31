'use strict'
const fs = require('fs')
const path = require('path')
const readline = require('readline')

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data')
const CONFIG_FILE = path.join(DATA_DIR, 'config.json')

function readFileConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) } catch { return {} }
}
function saveFileConfig(cfg) {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const tmp = `${CONFIG_FILE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, CONFIG_FILE)
}
function parseIds(value) {
  return [...new Set(String(value || '').split(/[,\s]+/).map((x) => x.trim()).filter((x) => /^\d+$/.test(x)))]
}
function envConfig() {
  const adminIds = parseIds([process.env.OWNER_ID, process.env.ADMIN_IDS].filter(Boolean).join(','))
  return {
    telegramToken: String(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    ownerId: adminIds[0] || '',
    adminIds,
    panelUrl: String(process.env.PTERODACTYL_URL || 'https://panel.sparta28-panel.boxd.sh').trim().replace(/\/+$/, ''),
    panelApiKey: String(process.env.PTERODACTYL_API_KEY || '').trim(),
    nestId: Number(process.env.PTERO_NEST_ID || 1) || 1,
    eggId: Number(process.env.PTERO_EGG_ID || 15) || 15,
    locationId: Number(process.env.PTERO_LOCATION_ID || 1) || 1,
    nodeId: Number(process.env.PTERO_NODE_ID || 1) || 1,
    dockerImage: String(process.env.PTERO_DOCKER_IMAGE || '').trim(),
    startup: String(process.env.PTERO_STARTUP || '').trim(),
    paymentInfo: String(process.env.PAYMENT_INFO || '').trim(),
    plans: {
      monthly: { memory: Number(process.env.MONTHLY_RAM || 512), disk: Number(process.env.MONTHLY_DISK || 2048), cpu: Number(process.env.MONTHLY_CPU || 50) },
      lifetime: { memory: Number(process.env.LIFETIME_RAM || 1024), disk: Number(process.env.LIFETIME_DISK || 5120), cpu: Number(process.env.LIFETIME_CPU || 100) }
    }
  }
}
function mergeConfig(fileCfg, envCfg) {
  const cfg = { ...fileCfg }
  for (const [k, v] of Object.entries(envCfg)) {
    if (v === '' || v === null || (Array.isArray(v) && !v.length)) continue
    cfg[k] = v
  }
  cfg.adminIds = parseIds([...(cfg.adminIds || []), cfg.ownerId].join(','))
  if (!cfg.ownerId && cfg.adminIds.length) cfg.ownerId = cfg.adminIds[0]
  cfg.plans = { ...(fileCfg.plans || {}), ...(envCfg.plans || {}) }
  return cfg
}
function mask(value) {
  const s = String(value || '')
  return s.length <= 8 ? '••••' : `${s.slice(0, 4)}••••${s.slice(-4)}`
}

// Neon first-run console, modelled on a Pterodactyl dispatcher console.
// Colour is opt-out with NO_COLOR (or FORCE_COLOR=0 / TERM=dumb). Ordinary
// non-TTY output stays plain; a real TTY, FORCE_COLOR, or a Pterodactyl/Wings
// server environment (whose web console renders ANSI despite stdout being a
// pipe) enables it.
function createConsoleTheme({ env = process.env, stream = process.stdout } = {}) {
  const force = env.FORCE_COLOR
  const inPanel = Boolean(env.P_SERVER_UUID || env.P_SERVER_LOCATION || env.SERVER_UUID)
  const enabled = !('NO_COLOR' in env) && env.TERM !== 'dumb' &&
    (force !== undefined ? !['0', 'false', ''].includes(String(force).toLowerCase()) : Boolean(stream?.isTTY || inPanel))
  const paint = (code, text) => enabled ? `\x1b[${code}m${text}\x1b[0m` : String(text)
  const stamp = () => new Date().toTimeString().slice(0, 8)
  const line = (level, code, message) => `${paint(code, `[${stamp()} ${level}]`)} ${paint(code, message)}`
  return {
    enabled,
    green: (text) => paint('1;92', text),
    cyan: (text) => paint('1;96', text),
    magenta: (text) => paint('1;95', text),
    info: (message) => line('INFO', '92', message),
    infoCyan: (message) => line('INFO', '96', message),
    success: (message) => line('SUCCESS', '1;92', message),
    warn: (message) => line('WARN', '1;93', message),
    system: (message) => `${paint('1;95', '[SYSTEM]')} ${paint('95', message)}`,
    prompt: (label) => `${paint('1;92', label)} ${paint('1;92', '▌')} `,
    banner() {
      const rule = '='.repeat(52)
      return [
        paint('1;95', rule),
        paint('1;95', '🤖  TYLORWHITE TELEGRAM DISPATCHER  🤖'),
        paint('1;95', rule)
      ]
    }
  }
}
// Pterodactyl console stdin is a pipe, not a TTY — always prompt when missing.
// Single shared readline with a line queue so pasted answers are not lost.
let rl = null
const lineQueue = []
const lineWaiters = []
function ensureReadline() {
  if (rl) return rl
  rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false })
  rl.on('line', (line) => {
    const waiter = lineWaiters.shift()
    if (waiter) waiter(String(line || '').trim())
    else lineQueue.push(String(line || '').trim())
  })
  return rl
}
async function prompt(question) {
  ensureReadline()
  process.stdout.write(question)
  const answer = lineQueue.length ? lineQueue.shift() : await new Promise((resolve) => lineWaiters.push(resolve))
  process.stdout.write('\n')
  return answer
}
function closePrompt() { if (rl) { rl.close(); rl = null } }
// First run: ask for token, then owner/admin ID, then panel details.
// Saved privately. Prompt order is deliberate: token first, owner ID second.
async function ensureConfig({
  ask = prompt,
  fileCfg = readFileConfig(),
  envCfg = envConfig(),
  save = saveFileConfig,
  output = console.log,
  theme = createConsoleTheme()
} = {}) {
  let cfg = mergeConfig(fileCfg, envCfg)
  const missing = []
  const needsSetup = !/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '') ||
    !/^\d+$/.test(cfg.ownerId || '') || !cfg.panelUrl ||
    (cfg.panelUrl && !cfg.panelApiKey) || !cfg.paymentInfo
  if (needsSetup) {
    output('')
    output(theme.info('Initializing environment...'))
    output(theme.info('Loading modules and config.json...'))
    output(theme.success('Connected to local configuration.'))
    output('')
    for (const bannerLine of theme.banner()) output(bannerLine)
    output(theme.system('Status: SETUP | First-time configuration'))
    output('')
    output(theme.infoCyan('Loading Telegram bot client...'))
    if (!/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '')) output(theme.warn('No bot token found in environment variables.'))
    output(theme.info('Type each answer in this console and press Enter.'))
  }
  while (!/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '')) {
    cfg.telegramToken = await ask(theme.prompt('Enter Telegram Bot Token:'))
    if (!/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '')) output(theme.warn('That does not look like a bot token (format 123456789:ABC...). Try again.'))
    else if (needsSetup) output(theme.success(`Telegram bot token accepted (${mask(cfg.telegramToken)}).`))
  }
  while (!/^\d+$/.test(cfg.ownerId || '')) {
    cfg.ownerId = await ask(theme.prompt('Enter Owner/Admin ID:'))
    if (!/^\d+$/.test(cfg.ownerId || '')) output(theme.warn('Owner/Admin ID must be numbers only (use @userinfobot if unsure). Try again.'))
    else if (needsSetup) output(theme.success(`Owner/Admin ID accepted (${cfg.ownerId}).`))
  }
  if (!cfg.panelUrl) cfg.panelUrl = (await ask(theme.prompt('Enter Pterodactyl Panel URL [https://panel.sparta28-panel.boxd.sh]:'))).replace(/\/+$/, '') || 'https://panel.sparta28-panel.boxd.sh'
  if (cfg.panelUrl && !cfg.panelApiKey) cfg.panelApiKey = await ask(theme.prompt('Enter Pterodactyl Application API Key:'))
  if (cfg.panelUrl && !cfg.eggId) cfg.eggId = Number(await ask(theme.prompt('Enter Egg ID [15]:'))) || 15
  if (cfg.panelUrl && !cfg.nestId) cfg.nestId = Number(await ask(theme.prompt('Enter Nest ID [1]:'))) || 1
  if (cfg.panelUrl && !cfg.locationId && !cfg.nodeId) cfg.locationId = Number(await ask(theme.prompt('Enter Location ID [1]:'))) || 1
  if (!cfg.paymentInfo) cfg.paymentInfo = await ask(theme.prompt('Enter Payment Info (M-Pesa/PayPal/crypto, blank to set later):'))
  cfg.adminIds = parseIds([cfg.ownerId, ...(cfg.adminIds || [])].join(','))
  if (!/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '')) missing.push('valid TELEGRAM_BOT_TOKEN')
  if (!/^\d+$/.test(cfg.ownerId || '')) missing.push('owner Telegram ID')
  if (missing.length) throw new Error(`Setup incomplete: missing ${missing.join(' and ')}. Set env vars or run in an interactive console to be prompted.`)
  // Persist only what we collected (env stays authoritative on later runs).
  closePrompt()
  save({ ...fileCfg, ...cfg })
  if (needsSetup) output(theme.success(`Setup saved. Token ${mask(cfg.telegramToken)} · owner ${cfg.ownerId} · panel ${cfg.panelUrl || 'not set yet (/setup)'}`))
  else output(`[setup] token ${mask(cfg.telegramToken)} · owner ${cfg.ownerId} · panel ${cfg.panelUrl || 'not set yet (/setup)'}`)
  return cfg
}
module.exports = { DATA_DIR, CONFIG_FILE, readFileConfig, saveFileConfig, parseIds, envConfig, mergeConfig, mask, createConsoleTheme, ensureConfig }
