const fs = require('fs')
const path = require('path')

// WhatsApp number checker using a dedicated Baileys session.
// WhatsApp has no public lookup API: a linked checker number is required.
// Owner pairs it once with /pairchecker <number>; session persists in data/wa-check.
let sock = null
let ready = false
let starting = null

function authDir() {
  const dir = path.join(process.cwd(), 'data', 'wa-check')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
function hasSession() {
  try { return fs.existsSync(path.join(authDir(), 'creds.json')) } catch { return false }
}

async function start(onPairingCode) {
  if (ready && sock) return sock
  if (starting) return starting
  starting = (async () => {
    let baileys
    try { baileys = await import('@whiskeysockets/baileys') }
    catch { throw new Error('Baileys not installed on server (npm install)') }
    const makeWASocket = baileys.default
    const { state, saveCreds } = await baileys.useMultiFileAuthState(authDir())
    sock = makeWASocket({ auth: state, printQRInTerminal: false, browser: ['TylorWhite Checker', 'Chrome', '1.0'] })
    sock.ev.on('creds.update', saveCreds)
    sock.ev.on('connection.update', (u) => {
      if (u.connection === 'open') { ready = true; console.log('[wa-check] checker session connected') }
      if (u.connection === 'close') { ready = false; sock = null; starting = null }
    })
    if (onPairingCode && !state.creds.registered) {
      await new Promise(r => setTimeout(r, 3000))
      const code = await sock.requestPairingCode(onPairingCode)
      return { pairingCode: code }
    }
    // wait briefly for open if session exists
    for (let i = 0; i < 20 && !ready; i++) await new Promise(r => setTimeout(r, 500))
    return sock
  })()
  try { return await starting } finally { if (!ready) starting = null }
}

async function pairChecker(number) {
  const digits = String(number).replace(/\D/g, '')
  const res = await start(digits)
  return res?.pairingCode || null
}

async function checkNumber(number) {
  const digits = String(number).replace(/\D/g, '')
  if (digits.length < 9 || digits.length > 15) return { status: 'invalid', digits }
  if (!hasSession()) return { status: 'no-session', digits }
  await start()
  if (!ready || !sock) return { status: 'offline', digits }
  const jid = `${digits}@s.whatsapp.net`
  let exists = false
  try {
    const res = await sock.onWhatsApp(jid)
    exists = !!(res && res[0] && res[0].exists)
  } catch (e) { return { status: 'error', digits, error: e.message } }
  if (!exists) return { status: 'not-on-whatsapp', digits }
  // Exists in registry. Probe profile signals: banned accounts lose
  // profile picture/status/devices even while registry entry remains.
  let pic = null, about = null, devices = null
  try { pic = await sock.profilePictureUrl(jid, 'image') } catch {}
  try { const s = await sock.fetchStatus(jid); about = s?.status || null } catch {}
  try { const d = await sock.getUSyncDevices([jid], false, false); devices = Array.isArray(d) ? d.length : null } catch {}
  if (!pic && !about && (devices === 0 || devices === 1)) return { status: 'likely-banned', digits, pic, about, devices }
  return { status: 'running', digits, pic, about, devices }
}

module.exports = { checkNumber, pairChecker, hasSession }
