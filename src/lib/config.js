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
  if (lineQueue.length) return lineQueue.shift()
  return new Promise((resolve) => lineWaiters.push(resolve))
}
function closePrompt() { if (rl) { rl.close(); rl = null } }
// First run: ask for token, then admin ID, then panel details. Saved privately.
async function ensureConfig({ ask = prompt } = {}) {
  const fileCfg = readFileConfig()
  let cfg = mergeConfig(fileCfg, envConfig())
  const missing = []
  if (!cfg.telegramToken || !cfg.ownerId) {
    console.log('\n👑 TylorWhite Pterodactyl reseller — first-time setup')
    console.log('Type each answer in this console and press Enter.\n')
  }
  while (!/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '')) {
    cfg.telegramToken = await ask('1️⃣ Enter your Telegram bot TOKEN (from @BotFather): ')
    if (!/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '')) console.log('⚠️ That does not look like a bot token (format 123456789:ABC...). Try again.')
  }
  while (!/^\d+$/.test(cfg.ownerId || '')) {
    cfg.ownerId = await ask('2️⃣ Enter the OWNER Telegram ID (your own ID; use @userinfobot if unsure): ')
    if (!/^\d+$/.test(cfg.ownerId || '')) console.log('⚠️ Owner ID must be numbers only. Try again.')
  }
  if (!cfg.panelUrl) cfg.panelUrl = (await ask('Pterodactyl panel URL (blank = https://panel.sparta28-panel.boxd.sh): ')).replace(/\/+$/, '')
  if (cfg.panelUrl && !cfg.panelApiKey) cfg.panelApiKey = await ask('Pterodactyl Application API key (Admin > Application API): ')
  if (cfg.panelUrl && !cfg.eggId) cfg.eggId = Number(await ask('Egg ID to deploy (blank = 15, Sparta28 Node.js egg): ')) || 15
  if (cfg.panelUrl && !cfg.nestId) cfg.nestId = Number(await ask('Nest ID (blank = 1): ')) || 1
  if (cfg.panelUrl && !cfg.locationId && !cfg.nodeId) cfg.locationId = Number(await ask('Location ID (blank = 1): ')) || 1
  if (!cfg.paymentInfo) cfg.paymentInfo = await ask('Payment info shown to buyers (M-Pesa/PayPal/crypto, blank to set later): ')
  cfg.adminIds = parseIds([cfg.ownerId, ...(cfg.adminIds || [])].join(','))
  if (!/^\d+:[\w-]{20,}$/.test(cfg.telegramToken || '')) missing.push('valid TELEGRAM_BOT_TOKEN')
  if (!/^\d+$/.test(cfg.ownerId || '')) missing.push('owner Telegram ID')
  if (missing.length) throw new Error(`Setup incomplete: missing ${missing.join(' and ')}. Set env vars or run in an interactive console to be prompted.`)
  // Persist only what we collected (env stays authoritative on later runs).
  closePrompt()
  saveFileConfig({ ...fileCfg, ...cfg })
  console.log(`[setup] token ${mask(cfg.telegramToken)} · owner ${cfg.ownerId} · panel ${cfg.panelUrl || 'not set yet (/setup)'}`)
  return cfg
}
module.exports = { DATA_DIR, CONFIG_FILE, readFileConfig, saveFileConfig, parseIds, envConfig, mergeConfig, mask, ensureConfig }
