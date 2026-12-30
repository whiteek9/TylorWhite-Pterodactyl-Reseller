'use strict'
const crypto = require('crypto')
const { esc } = require('./lib/telegram')
const { t, LANGUAGES, isLanguage } = require('./lib/i18n')
const { PLANS, expiryFor, isExpired, expiringSoon, CLAIM_OFFER_END, CLAIM_MAX, CLAIM_LIMITS, CLAIM_POOL_MEMORY_MB, daysRemaining } = require('./lib/plans')
const { getSong } = require('./lib/music')
const waCheck = require('./lib/wa-check')
const { askChatbot } = require('./lib/chatbot')
const moviesLib = require('./lib/movies')
const { saveFileConfig, mask } = require('./lib/config')

const MENU_IMAGES = [
  'https://www.image2url.com/r2/default/images/1798627993483-1ab12701-13c6-4de9-8986-1078f9cf70f6.jpeg',
  'https://www.image2url.com/r2/default/images/1798628041001-98ff84e5-4159-464f-9b39-5abf856d3c45.jpeg',
  'https://www.image2url.com/r2/default/images/1798628085807-a1e8829c-dc15-4d87-9a7c-e0b1de8c06a9.jpeg',
  'https://files.catbox.moe/mwhmtj.jpg',
  'https://files.catbox.moe/qzf6vw.jpeg',
  'https://files.catbox.moe/ep9vkw.jpeg',
  'https://files.catbox.moe/oaydld.jpeg',
  'https://files.catbox.moe/qy7bq5.jpeg'
]
const BOT_NAME = 'TylorWhite Pterodactyl reseller'

function createBot({ tg, db, cfg, panel, music = { getSong }, chatbot = { askChatbot } }) {
  const pending = new Map() // userId -> {action, ...}
  const rate = new Map()
  let me = null

  db.data ||= {}
  db.data.users = (db.data.users && typeof db.data.users === 'object' && !Array.isArray(db.data.users)) ? db.data.users : {}
  for (const k of ['admins', 'premiums', 'owners']) if (!Array.isArray(db.data[k])) db.data[k] = []
  for (const k of ['bans', 'orders', 'servers', 'settings', 'complaints']) if (!db.data[k] || typeof db.data[k] !== 'object' || Array.isArray(db.data[k])) db.data[k] = {}
  db.data.counters ||= { order: 0, server: 0, complaint: 0 }
  db.data.counters.order ||= 0; db.data.counters.server ||= 0; db.data.counters.complaint ||= 0
  const isOwner = (id) => String(id) === String(cfg.ownerId) || db.data.owners.includes(String(id))
  const isAdmin = (id) => isOwner(id) || db.data.admins.includes(String(id)) || (cfg.adminIds || []).includes(String(id))
  const isPremium = (id) => isAdmin(id) || db.data.premiums.includes(String(id))
  const isBanned = (id) => Boolean(db.data.bans[String(id)])
  function user(from) {
    const id = String(from.id)
    if (!db.data.users[id]) db.data.users[id] = { id, firstName: from.first_name || '', username: from.username || '', lang: null, chatbot: false, menuIndex: 0, createdAt: new Date().toISOString() }
    const u = db.data.users[id]
    u.firstName = from.first_name || u.firstName
    u.username = from.username || u.username
    return u
  }
  const langOf = (u) => u.lang || 'en'
  const claimCount = (id) => Math.max(Number(db.data.users[String(id)]?.claimCount || 0), Object.values(db.data.servers).filter((x) => String(x.telegramId) === String(id) && x.planId === 'claim').length)
  const claimDaysLeft = () => daysRemaining(CLAIM_OFFER_END)
  const claimOpen = () => Date.now() <= new Date(CLAIM_OFFER_END).getTime()
  const claimPoolUsed = () => Object.values(db.data.servers).filter((x) => x.planId === 'claim' && x.status === 'active').reduce((sum, x) => sum + (Number(x.resources?.memory) > 0 ? Number(x.resources.memory) : CLAIM_LIMITS.memory), 0)
  const claimPoolLeft = () => Math.max(0, CLAIM_POOL_MEMORY_MB - claimPoolUsed())
  const openComplaints = () => Object.values(db.data.complaints).filter((c) => c && c.status === 'open')
  function rateLimited(id) {
    const now = Date.now()
    const hits = (rate.get(id) || []).filter((x) => now - x < 10000)
    hits.push(now)
    rate.set(id, hits)
    return hits.length > 12
  }
  const send = (chatId, text, extra = {}) => tg.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...extra })
  async function sendChunked(chatId, header, lines, extra = {}) {
    const MAX = 3400
    const chunks = []
    let cur = header
    for (const line of lines) {
      const piece = String(line).slice(0, MAX - 100)
      if (cur.length + piece.length + 2 > MAX) { chunks.push(cur); cur = piece } else cur += (cur ? '\n\n' : '') + piece
    }
    if (cur || !chunks.length) chunks.push(cur || header)
    let last
    for (let i = 0; i < chunks.length; i++) {
      const text = chunks.length > 1 ? `${chunks[i]}\n\n<i>Part ${i + 1}/${chunks.length}</i>` : chunks[i]
      last = await send(chatId, text, i === chunks.length - 1 ? extra : {})
    }
    return last
  }
  const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } })
  const btn = (text, data) => ({ text, callback_data: data })

  function mainKeyboard(u) {
    const l = langOf(u)
    const rows = [
      [btn(t(l, 'buy'), 'buy'), btn(t(l, 'myServers'), 'myservers')],
      [btn(`🎁 Claim Free Server (${claimCount(u.id)}/${CLAIM_MAX} · ${claimDaysLeft()}d left)`, 'claim')],
      [btn(t(l, 'music'), 'music'), btn('🎬 Recent Movies/TV', 'recent')],
      [btn(t(l, 'getId'), 'getid')],
      [btn(t(l, 'chatbot') + (u.chatbot ? ' ✅' : ''), 'chatbot'), btn('📖 See Manual', 'manual:0')],
      [btn('✅ Check WhatsApp Number', 'wacheck')],
      [btn(t(l, 'language'), 'language')],
      [{ text: t(l, 'addGroup'), url: `https://t.me/${me?.username || ''}?startgroup=true` }, { text: t(l, 'addChannel'), url: `https://t.me/${me?.username || ''}?startchannel=true` }],
      [btn('🆘 Complaints / Report a Problem', 'complaint'), btn(t(l, 'help'), 'help')]
    ]
    if (isPremium(u.id)) rows.push([btn('⭐ Create Server (Premium)', 'premcreate')])
    if (isAdmin(u.id)) rows.push([btn(t(l, 'admin'), 'admin')])
    return kb(rows)
  }
  async function sendMenu(chatId, u) {
    const l = langOf(u)
    const caption = `👑 <b>${BOT_NAME}</b>\n${t(l, 'welcome')}, ${esc(u.firstName || 'friend')}!\n\n${t(l, 'menuText')}\n\n💰 Monthly <b>$1.50/month</b> · Lifetime <b>$10</b>\n🎁 <b>FREE CLAIM:</b> up to ${CLAIM_MAX} servers (max ${CLAIM_LIMITS.memory}MB RAM each) — ${claimDaysLeft()} days left (ends 30 Jan 2027)\n<i>Owner: Tylor White</i>`
    const start = (u.menuIndex || 0) % MENU_IMAGES.length
    u.menuIndex = (u.menuIndex || 0) + 1
    db.saveSoon()
    for (let i = 0; i < MENU_IMAGES.length; i++) {
      const image = MENU_IMAGES[(start + i) % MENU_IMAGES.length]
      try { return await tg.call('sendPhoto', { chat_id: chatId, photo: image, caption, parse_mode: 'HTML', ...mainKeyboard(u) }) }
      catch (e) { console.error('[menu-image] failed', image, e.message) }
    }
    return send(chatId, caption, mainKeyboard(u))
  }
  function languageKeyboard() {
    const rows = []
    for (let i = 0; i < LANGUAGES.length; i += 3) rows.push(LANGUAGES.slice(i, i + 3).map((l) => btn(l.name, `lang:${l.code}`)))
    return kb(rows)
  }
  const GROUP_LINK = process.env.FORCE_GROUP_LINK || 'https://t.me/+qz0zjuKFTkA0ZjRk'
  const CHANNEL_LINK = process.env.FORCE_CHANNEL_LINK || 'https://t.me/whiteinc2026'
  const CHANNEL_ID = process.env.FORCE_CHANNEL_ID || '@whiteinc2026'
  const GROUP_ID = process.env.FORCE_GROUP_ID || ''
  async function gateOrMenu(chatId, u) {
    if (u.joinedVerified || isAdmin(u.id)) return sendMenu(chatId, u)
    const joined = await checkJoined(u)
    if (joined) { u.joinedVerified = true; db.save(); return sendMenu(chatId, u) }
    return askJoin(chatId, u)
  }
  async function askJoin(chatId, u) {
    return send(chatId, '🔐 <b>One last step!</b>\n\nJoin our group and follow our channel first, then tap ✅ Verify:', { reply_markup: { inline_keyboard: [
      [{ text: '👥 Join Group', url: GROUP_LINK }],
      [{ text: '📢 Follow Channel', url: CHANNEL_LINK }],
      [{ text: '✅ I Joined — Verify', callback_data: 'verifyjoin' }]
    ] } })
  }
  async function checkJoined(u) {
    const okStatus = (m) => ['member', 'administrator', 'creator'].includes(m?.status)
    try { if (!okStatus(await tg.call('getChatMember', { chat_id: CHANNEL_ID, user_id: Number(u.id) }))) return false }
    catch (e) { console.error('[force-join] cannot check channel membership (is bot admin in channel?):', e.message); return null }
    if (GROUP_ID) { try { if (!okStatus(await tg.call('getChatMember', { chat_id: GROUP_ID, user_id: Number(u.id) }))) return false } catch { return false } }
    return true
  }
  async function askLanguage(chatId, u) {
    return send(chatId, `🌐 ${t(langOf(u), 'chooseLanguage')}`, languageKeyboard())
  }
  async function notifyAdmins(text, extra = {}) {
    const ids = [...new Set([cfg.ownerId, ...db.data.owners, ...db.data.admins, ...(cfg.adminIds || [])].map(String).filter(Boolean))]
    for (const id of ids) { try { await send(id, text, extra) } catch {} }
  }

  // ---------- provisioning ----------
  async function provision({ telegramId, planId, orderId = null, resources = null, issuedBy = null, serverName = null, customPassword = null, expiresAt = null }) {
    if (orderId) {
      const order = db.data.orders[orderId]
      if (!order) throw new Error('Order not found')
      if (order.status === 'approved' && order.serverId) return db.data.servers[order.serverId] // idempotent
      if (order.status === 'provisioning') throw new Error('This order is already being provisioned.')
      order.status = 'provisioning'
      db.save()
    }
    try {
      const buyer = db.data.users[String(telegramId)] || { id: String(telegramId), firstName: 'Customer', username: '' }
      const ord = orderId ? db.data.orders[orderId] : null
      const { user: panelUser, password, created } = await panel.ensureUser({ telegramId, firstName: buyer.firstName, username: buyer.username, customPassword: customPassword || ord?.customPassword || null })
      const res = resources || ord?.resources || null
      const server = await panel.createServer({ userId: panelUser.id, name: serverName || ord?.serverName || `${PLANS[planId].name}-${telegramId}`, planId, resources: res })
      const id = `srv${++db.data.counters.server}`
      const record = {
        id, telegramId: String(telegramId), planId, orderId, issuedBy,
        panelServerId: server.id, identifier: server.identifier, name: server.name,
        panelUsername: panelUser.username, panelEmail: panelUser.email,
        status: 'active', createdAt: new Date().toISOString(), expiresAt: expiresAt || ord?.expiresAt || expiryFor(planId), resources: res, warnedAt: null
      }
      db.data.servers[id] = record
      if (planId === 'claim' && db.data.users[String(telegramId)]) db.data.users[String(telegramId)].claimCount = claimCount(telegramId)
      if (orderId) { db.data.orders[orderId].status = 'approved'; db.data.orders[orderId].serverId = id; delete db.data.orders[orderId].customPassword }
      db.save()
      const lines = [
        '🎉 <b>Your panel is ready!</b>', '',
        `🌐 Panel: ${esc(cfg.panelUrl)}`,
        `👤 Username: <code>${esc(panelUser.username)}</code>`,
        password ? `🔑 Password: <code>${esc(password)}</code>\n⚠️ Save it now and change it after first login. It is shown only once.` : '🔑 Use your existing panel password (same account as before).',
        `🖥 Server: ${esc(server.name)} (${esc(server.identifier || '')})`,
        `📦 Plan: ${PLANS[planId].name}`,
        `⏰ Expires: ${record.expiresAt ? new Date(record.expiresAt).toUTCString() : 'Never (lifetime)'}`
      ]
      if (planId === 'claim') lines.push(`🎁 <b>Free claim ${claimCount(telegramId)}/${CLAIM_MAX}</b> — <b>${daysRemaining(record.expiresAt)} days remaining</b> until offer ends (30 Jan 2027).`)
      if (res) lines.push(`📐 Size: RAM ${res.memory || '∞'} MB · Disk ${res.disk || '∞'} MB · CPU ${res.cpu || '∞'}%`)
      try { await send(telegramId, lines.join('\n')) } catch {}
      return record
    } catch (error) {
      if (orderId && db.data.orders[orderId]) { db.data.orders[orderId].status = 'pending'; db.save() }
      throw error
    }
  }

  async function checkExpiry() {
    for (const server of Object.values(db.data.servers)) {
      try {
        if (expiringSoon(server) && !server.warnedAt) {
          server.warnedAt = new Date().toISOString(); db.saveSoon()
          await send(server.telegramId, `⚠️ Your ${server.planId === 'claim' ? 'free claimed' : 'Monthly'} panel <b>${esc(server.name)}</b> expires on ${new Date(server.expiresAt).toUTCString()} (${daysRemaining(server.expiresAt)} days remaining).${server.planId === 'claim' ? ' Buy a plan to keep it after the offer.' : ' Renew for $1.50 to keep it.'}`, server.planId === 'claim' ? kb([[btn('🛒 Buy Panel', 'buy')]]) : kb([[btn('🔄 Renew', `renew:${server.id}`)]])).catch(() => {})
        }
        if (isExpired(server)) {
          await panel.suspend(server.panelServerId)
          server.status = 'suspended'; db.save()
          await send(server.telegramId, `⏸ Your ${server.planId === 'claim' ? 'free claimed' : 'Monthly'} panel <b>${esc(server.name)}</b> expired and was suspended.${server.planId === 'claim' ? ' The free offer has ended — buy a plan to restore.' : ' Renew for $1.50 to restore it.'}`).catch(() => {})
          await notifyAdmins(`⏸ Server ${esc(server.name)} (user ${server.telegramId}) expired and was suspended.`)
        }
      } catch (e) { console.error('[expiry]', server.id, e.message) }
    }
  }

  // ---------- flows ----------

  async function startClaim(chatId, u) {
    const count = claimCount(u.id)
    if (!claimOpen()) return send(chatId, '🎁 The free claim offer ended on <b>30 Jan 2027</b>. Buy Monthly $1.50 or Lifetime $10 instead.', kb([[btn('🛒 Buy Panel', 'buy')]]))
    if (count >= CLAIM_MAX) return send(chatId, `🎁 You have claimed <b>${count}/${CLAIM_MAX}</b> free servers — maximum reached. ⏳ ${claimDaysLeft()} days remaining on the offer.`, kb([[btn('🖥 My Servers', 'myservers')]]))
    if (claimPoolLeft() <= 0) return send(chatId, `🎁 <b>Free claim paused</b> — the free pool (${CLAIM_POOL_MEMORY_MB}MB RAM total) is full right now. ⏳ ${claimDaysLeft()} days remaining on the offer; try again later or buy a plan.`, kb([[btn('🛒 Buy Panel', 'buy')], [btn('🆘 Complaints / Report a Problem', 'complaint')]]))
    const orderId = `ord${++db.data.counters.order}`
    db.data.orders[orderId] = { id: orderId, telegramId: u.id, planId: 'claim', amountUsd: 0, status: 'claim', expiresAt: new Date(CLAIM_OFFER_END).toISOString(), createdAt: new Date().toISOString() }
    db.save(); pending.set(u.id, { action: 'serverName', orderId, claim: true })
    return send(chatId, `🎁 <b>Claim Free Server</b> (${count}/${CLAIM_MAX} claimed)\n⏳ <b>${claimDaysLeft()} days remaining</b> — offer ends 30 Jan 2027. Claimed server runs until then, max ${CLAIM_LIMITS.memory}MB RAM / ${CLAIM_LIMITS.disk}MB disk / ${CLAIM_LIMITS.cpu}% CPU each. Free pool left: ${claimPoolLeft()}MB RAM.\n\n🖥 What should your <b>server name</b> be? Send a name, or <code>auto</code>:`)
  }
  async function submitClaimSize(chatId, u, text) {
    const state = pending.get(u.id); const order = db.data.orders[state.orderId]
    if (!order) { pending.delete(u.id); return send(chatId, 'Claim expired, tap 🎁 Claim again.') }
    if (!claimOpen()) { pending.delete(u.id); return send(chatId, '🎁 The free claim offer has ended (30 Jan 2027).') }
    if (claimCount(u.id) >= CLAIM_MAX) { pending.delete(u.id); return send(chatId, `🎁 Maximum ${CLAIM_MAX} free servers reached.`) }
    const parts = String(text || '').trim().split(/\s+/).map(Number)
    if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n <= 0)) return send(chatId, `⚠️ Send 3 whole numbers above 0: <code>RAM DISK CPU</code> e.g. <code>512 2048 50</code>. Max per free server: ${CLAIM_LIMITS.memory}MB RAM / ${CLAIM_LIMITS.disk}MB disk / ${CLAIM_LIMITS.cpu}% CPU (no unlimited):`)
    const [memory, disk, cpu] = parts
    if (memory > CLAIM_LIMITS.memory || disk > CLAIM_LIMITS.disk || cpu > CLAIM_LIMITS.cpu) return send(chatId, `⚠️ Too big for a free claim. Max: <b>${CLAIM_LIMITS.memory}MB RAM / ${CLAIM_LIMITS.disk}MB disk / ${CLAIM_LIMITS.cpu}% CPU</b>. Send a smaller size, e.g. <code>512 2048 50</code>:`)
    if (memory > claimPoolLeft()) return send(chatId, claimPoolLeft() <= 0 ? `🎁 <b>Free claim paused</b> — the free pool (${CLAIM_POOL_MEMORY_MB}MB RAM total) is full right now. Try again later or buy a plan.` : `⚠️ Only <b>${claimPoolLeft()}MB RAM</b> left in the free pool. Send RAM ≤ ${claimPoolLeft()}MB, e.g. <code>${claimPoolLeft()} 2048 50</code>:`)
    order.resources = { memory, disk, cpu }; db.save(); pending.delete(u.id)
    await send(chatId, `🎁 Creating your free server — RAM ${memory} MB · Disk ${disk} MB · CPU ${cpu}% …`)
    try { await provision({ telegramId: u.id, planId: 'claim', orderId: order.id }); return }
    catch (e) { order.status = 'claim'; db.save(); pending.set(u.id, { action: 'claimSize', orderId: order.id }); return send(chatId, `❌ Create failed: ${esc(e.message)}\nTry a different size: <code>RAM DISK CPU</code>`) }
  }

  const COMPLAINT_CATEGORIES = {
    create: "Can't create server",
    login: 'Panel login',
    payment: 'Payment',
    offline: 'Server offline',
    other: 'Other'
  }
  async function startComplaint(chatId, u) {
    pending.delete(u.id)
    return send(chatId, '🆘 <b>Complaints / Report a Problem</b>\n\nWhat is the problem about? Choose a category:', kb([
      [btn("🖥 Can't create server", 'complaint:cat:create')],
      [btn('🔑 Panel login', 'complaint:cat:login'), btn('💳 Payment', 'complaint:cat:payment')],
      [btn('📴 Server offline', 'complaint:cat:offline'), btn('❓ Other', 'complaint:cat:other')],
      [btn(t(langOf(u), 'back'), 'menu')]
    ]))
  }
  async function submitComplaint(chatId, u, category, text) {
    const description = String(text || '').trim()
    if (description.length < 5) return send(chatId, '⚠️ Please describe the problem in a bit more detail (at least 5 characters):')
    pending.delete(u.id)
    const id = `cmp${++db.data.counters.complaint}`
    const complaint = {
      id, telegramId: u.id, firstName: u.firstName || '', username: u.username || '',
      category, categoryLabel: COMPLAINT_CATEGORIES[category] || 'Other',
      text: description.slice(0, 2000), status: 'open', createdAt: new Date().toISOString(),
      resolvedAt: null, resolvedBy: null
    }
    db.data.complaints[id] = complaint
    db.save()
    await notifyAdmins(`🆘 <b>New complaint ${id}</b>\n📂 Category: <b>${esc(complaint.categoryLabel)}</b>\n👤 ${esc(complaint.firstName || 'User')} (@${esc(complaint.username || '-')}) ID <code>${esc(u.id)}</code>\n🕐 ${esc(complaint.createdAt)}\n\n📝 ${esc(complaint.text.slice(0, 1500))}`, kb([[btn(`✅ Resolve ${id}`, `resolvecomplaint:${id}`)]]))
    return send(chatId, `🆘 <b>Complaint received!</b>\n\n🧾 Complaint ID: <code>${id}</code>\n📂 Category: ${esc(complaint.categoryLabel)}\n📌 Status: <b>open</b>\n\nAdmins have been notified. We will message you here when it is resolved.`, kb([[btn(t(langOf(u), 'back'), 'menu')]]))
  }
  async function resolveComplaint(chatId, u, id) {
    if (!isAdmin(u.id)) return send(chatId, 'Admins only.')
    const c = db.data.complaints[id]
    if (!c) return send(chatId, `🆘 Complaint <code>${esc(id)}</code> not found.`)
    if (c.status === 'resolved') return send(chatId, `✅ Complaint <code>${esc(id)}</code> is already resolved.`)
    c.status = 'resolved'; c.resolvedAt = new Date().toISOString(); c.resolvedBy = u.id
    db.save()
    await send(c.telegramId, `✅ <b>Your complaint ${esc(id)} has been resolved.</b>\n📂 ${esc(c.categoryLabel)}\n📝 ${esc(String(c.text || '').slice(0, 500))}\n\nIf the problem continues, tap 🆘 Complaints / Report a Problem again.`).catch(() => {})
    return send(chatId, `✅ Complaint <code>${esc(id)}</code> resolved and user notified. Open complaints left: <b>${openComplaints().length}</b>`)
  }
  async function startBuy(chatId, u) {
    const l = langOf(u)
    return send(chatId, `🛒 <b>${t(l, 'plans')}</b>\n\n📅 <b>Monthly — $1.50/month</b>\n♾️ <b>Lifetime — $10 once</b>`, kb([
      [btn(`📅 ${t(l, 'monthly')}`, 'plan:monthly')],
      [btn(`♾️ ${t(l, 'lifetime')}`, 'plan:lifetime')],
      [btn(t(l, 'back'), 'menu')]
    ]))
  }
  async function choosePlan(chatId, u, planId, renewServerId = null) {
    const plan = PLANS[planId]
    if (!plan) return
    const orderId = `ord${++db.data.counters.order}`
    db.data.orders[orderId] = { id: orderId, telegramId: u.id, planId, amountUsd: plan.priceUsd, status: 'awaiting_proof', renewServerId, createdAt: new Date().toISOString() }
    db.save()
    pending.set(u.id, { action: 'serverName', orderId })
    return send(chatId, `🧾 <b>Order ${orderId}</b> — ${plan.name} <b>$${plan.priceUsd.toFixed(2)}</b>\n\n🖥 What should your <b>server name</b> be?\nSend a name, or send <code>auto</code>:`)
  }
  async function submitServerName(chatId, u, text) {
    const state = pending.get(u.id); const order = db.data.orders[state.orderId]
    const name = String(text || '').trim()
    if (name.toLowerCase() !== 'auto') {
      if (name.length < 3 || name.length > 40) return send(chatId, '⚠️ Server name must be 3-40 characters. Send a name, or <code>auto</code>:')
      order.serverName = name
    }
    db.save(); pending.set(u.id, { action: 'panelPassword', orderId: order.id })
    return send(chatId, '🔑 Choose your <b>panel password</b> (min 8 characters), or send <code>auto</code> to generate one:')
  }
  async function submitPanelPassword(chatId, u, text) {
    const state = pending.get(u.id); const order = db.data.orders[state.orderId]
    const pw = String(text || '').trim()
    if (pw.toLowerCase() !== 'auto') {
      if (pw.length < 8) return send(chatId, '⚠️ Password must be at least 8 characters, or send <code>auto</code>:')
      order.customPassword = pw
    }
    db.save(); pending.delete(u.id)
    if (order.status === 'claim') { pending.set(u.id, { action: 'claimSize', orderId: order.id }); return send(chatId, `📐 Choose your <b>server size</b> (free claim caps apply)\nSend: <code>RAM DISK CPU</code>\n• Max: <b>${CLAIM_LIMITS.memory}MB RAM / ${CLAIM_LIMITS.disk}MB disk / ${CLAIM_LIMITS.cpu}% CPU</b> — no unlimited\n• Free pool left: <b>${claimPoolLeft()}MB RAM</b> of ${CLAIM_POOL_MEMORY_MB}MB total\nExamples: <code>512 2048 50</code> · <code>256 1024 25</code>`) }
    if (order.status === 'premium') {
      await send(chatId, '⭐ Creating your premium server…')
      try { await provision({ telegramId: u.id, planId: 'lifetime', orderId: order.id }); return }
      catch (e) { return send(chatId, `❌ Create failed: ${esc(e.message)}`) }
    }
    return send(chatId, `✅ Server: <b>${esc(order.serverName || 'auto')}</b> · Password: ${order.customPassword ? 'your choice' : 'auto-generated'}\n\nChoose payment method:`, kb([
      [btn('📱 M-Pesa', `pay:${order.id}:mpesa`), btn('💳 PayPal', `pay:${order.id}:paypal`)]
    ]))
  }
  async function choosePayment(chatId, u, orderId, method) {
    const order = db.data.orders[orderId]
    if (!order || order.telegramId !== u.id) return
    order.method = method; db.save()
    if (method === 'mpesa') {
      pending.set(u.id, { action: 'mpesaNumber', orderId })
      return send(chatId, '📱 <b>M-Pesa payment</b>\n\nEnter your M-Pesa phone number (e.g. 0712345678):')
    }
    pending.set(u.id, { action: 'proof', orderId })
    const pay = cfg.paymentInfo || db.data.settings.paymentInfo || 'PayPal: ask admin'
    return send(chatId, `💳 <b>PayPal</b> — $${order.amountUsd.toFixed(2)}\n${esc(pay)}\n\n${t(langOf(u), 'sendProof')}`)
  }
  async function submitMpesaNumber(chatId, u, text) {
    const state = pending.get(u.id)
    const order = db.data.orders[state.orderId]
    const num = String(text || '').replace(/[\s-]/g, '').replace(/^\+?254/, '0')
    if (!/^0[17]\d{8}$/.test(num)) return send(chatId, '⚠️ That does not look like a Kenyan M-Pesa number. Enter it like 0712345678:')
    const rate = Number(process.env.USD_KES_RATE || cfg.usdKesRate || 130)
    const kes = Math.ceil(order.amountUsd * rate)
    order.mpesaNumber = num; order.amountKes = kes; db.save()
    pending.set(u.id, { action: 'proof', orderId: order.id })
    return send(chatId, `📱 <b>Pay with M-Pesa</b>\n\n1️⃣ Go to M-Pesa → Send Money\n2️⃣ Number: <b>0703247129</b>\n3️⃣ Amount: <b>KES ${kes}</b> (${PLANS[order.planId].name} $${order.amountUsd.toFixed(2)})\n4️⃣ Enter your M-Pesa PIN\n\n✅ After paying, send the <b>M-Pesa confirmation code</b> (e.g. QK12ABC345) or a screenshot here. Your panel is created once an admin confirms.`)
  }
  async function submitProof(msg, u, proofText) {
    const state = pending.get(u.id)
    if (!state || state.action !== 'proof') return false
    const order = db.data.orders[state.orderId]
    if (!order) return false
    order.status = 'pending'
    order.proof = proofText
    pending.delete(u.id)
    db.save()
    await send(msg.chat.id, t(langOf(u), 'proofReceived'))
    const text = `🧾 <b>New payment proof</b>\nOrder: ${order.id}\nUser: ${esc(u.firstName)} (@${esc(u.username || '-')}) ID <code>${u.id}</code>\nPlan: ${PLANS[order.planId].name} $${order.amountUsd.toFixed(2)}${order.amountKes ? ` (KES ${order.amountKes})` : ''}\nMethod: ${esc(order.method || '-')}${order.mpesaNumber ? ` · M-Pesa ${esc(order.mpesaNumber)}` : ''}\nProof: ${esc(proofText)}`
    await notifyAdmins(text, kb([[btn('✅ Approve', `approve:${order.id}`), btn('❌ Reject', `reject:${order.id}`)]]))
    return true
  }
  async function myServers(chatId, u) {
    const mine = Object.values(db.data.servers).filter((s) => s.telegramId === u.id)
    if (!mine.length) return send(chatId, t(langOf(u), 'noServers'), kb([[btn(t(langOf(u), 'buy'), 'buy')]]))
    for (const s of mine) {
      const rows = s.planId === 'monthly' ? [[btn(t(langOf(u), 'renew'), `renew:${s.id}`)]] : s.planId === 'claim' ? [[btn('🛒 Buy to keep it', 'buy')]] : []
      await send(chatId, `🖥 <b>${esc(s.name)}</b>\n📦 ${PLANS[s.planId].name} · ${esc(s.status)}\n⏰ ${t(langOf(u), 'expires')}: ${s.expiresAt ? `${new Date(s.expiresAt).toUTCString()} (${daysRemaining(s.expiresAt)} days remaining)` : t(langOf(u), 'never')}${s.resources ? `\n📐 RAM ${s.resources.memory || '∞'} MB · Disk ${s.resources.disk || '∞'} MB · CPU ${s.resources.cpu || '∞'}%` : ''}\n🌐 ${esc(cfg.panelUrl || '')}`, kb(rows))
    }
  }
  async function getId(chatId, from, u) {
    const caption = `🪪 <b>Your Telegram ID</b>\n\n🆔 ID: <code>${from.id}</code>\n👤 Name: ${esc([from.first_name, from.last_name].filter(Boolean).join(' '))}\n🔗 Username: ${from.username ? '@' + esc(from.username) : '-'}\n🌐 Language: ${esc(langOf(u))}`
    try {
      const photos = await tg.call('getUserProfilePhotos', { user_id: from.id, limit: 1 })
      const sizes = photos?.photos?.[0]
      if (sizes?.length) {
        return await tg.call('sendPhoto', { chat_id: chatId, photo: sizes[sizes.length - 1].file_id, caption, parse_mode: 'HTML' })
      }
    } catch {}
    return send(chatId, caption)
  }
  async function handleMusic(chatId, u, query) {
    await send(chatId, `${t(langOf(u), 'searching')} ${esc(query)}`)
    try {
      const result = await music.getSong(query)
      const title = `${result.track.title}${result.track.artist ? ' — ' + result.track.artist : ''}`
      let sentAny = false
      if (result.audio) {
        await tg.callForm('sendAudio', { chat_id: String(chatId), title: result.track.title.slice(0, 64), performer: (result.track.artist || '').slice(0, 64), caption: `🎵 ${title}` }, { audio: { name: 'song.mp3', buffer: result.audio.buffer, type: result.audio.mime } })
        sentAny = true
      } else if (result.preview) {
        await tg.call('sendAudio', { chat_id: chatId, audio: result.preview.url, title: result.preview.title || result.track.title, caption: `🎵 ${title} (preview — full audio provider unavailable)` })
        sentAny = true
      }
      if (result.video) {
        await tg.callForm('sendVideo', { chat_id: String(chatId), caption: `🎬 ${title}`, supports_streaming: 'true' }, { video: { name: 'video.mp4', buffer: result.video.buffer, type: 'video/mp4' } })
        sentAny = true
      }
      if (!sentAny) throw new Error(result.audioError || result.videoError || 'no media')
      if (!result.video) await send(chatId, `🎬 Video: ${result.track.url}`)
    } catch (e) {
      console.error('[music]', e.message)
      await send(chatId, t(langOf(u), 'musicFailed'))
    }
  }
  function adminKeyboard(u) {
    return kb([
      [btn('🎁 Issue Panel', 'admin:issue'), btn('🧾 Pending Orders', 'admin:orders')],
      [btn('👑 Admins', 'admin:admins'), btn('🚫 Banned', 'admin:banned')],
      [btn('⚙️ Setup Panel/Payment', 'admin:setup'), btn('📣 Broadcast', 'admin:broadcast')],
      [btn('🗑️ Delete Server', 'admin:deleteserver')],
      [btn('⭐ Add Premium', 'admin:addprem'), btn('👑 Add Owner', 'admin:addowner')],
      [btn('🖥 Bot Servers', 'admin:botservers'), btn('🌐 All Servers', 'admin:allservers')],
        [btn('👥 All Users', 'admin:allusers'), btn('👥 Users', 'admin:users')],
      [btn(`🆘 Complaints (${openComplaints().length} open)`, 'admin:complaints')],
      [btn(t(langOf(u), 'back'), 'menu')]
    ])
  }
  async function promptDeleteByUser(chatId, u, targetId) {
    const mine = Object.values(db.data.servers).filter((x) => x.telegramId === String(targetId))
    if (!mine.length) return send(chatId, `No servers found for user <code>${esc(targetId)}</code>.`)
    for (const srv of mine) {
      await send(chatId, `🗑️ Delete <b>${esc(srv.name)}</b> (${esc(srv.identifier || '')})\nOwner: <code>${esc(srv.telegramId)}</code> · ${PLANS[srv.planId].name}\n⚠️ This permanently deletes the server and its files.`, kb([[btn('✅ Yes, delete', `delserver:${srv.id}`), btn('❌ Cancel', 'admin')]]))
    }
  }
  async function deleteServerRecord(chatId, u, recordId) {
    const srv = db.data.servers[recordId]
    if (!srv) return send(chatId, 'Server not found (already deleted?).')
    try { await panel.deleteServer(srv.panelServerId) } catch (e) { if (e.status !== 404) return send(chatId, `❌ Delete failed: ${esc(e.message)}`) }
    delete db.data.servers[recordId]; db.save()
    await send(srv.telegramId, `🗑️ Your server <b>${esc(srv.name)}</b> was deleted by an admin.`).catch(() => {})
    return send(chatId, `✅ Deleted server <b>${esc(srv.name)}</b> of user <code>${esc(srv.telegramId)}</code>.`)
  }
  async function handleAdminAction(chatId, u, action) {
    if (action === 'complaints') {
      try {
        const list = openComplaints().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        if (!list.length) return send(chatId, '🆘 <b>Complaints</b>\n\n✅ No open complaints.')
        const lines = list.map((c) => `🧾 <code>${esc(c.id)}</code> · 📂 <b>${esc(c.categoryLabel || c.category || 'Other')}</b> · 📌 open\n   👤 ${esc(c.firstName || 'User')} (@${esc(c.username || '-')}) ID <code>${esc(c.telegramId)}</code>\n   🕐 ${esc(c.createdAt)}\n   📝 ${esc(String(c.text || '').slice(0, 800))}\n   ✅ Resolve: <code>/resolve ${esc(c.id)}</code>`)
        return await sendChunked(chatId, `🆘 <b>Open complaints (${list.length})</b>`, lines)
      } catch (e) { console.error('[admin:complaints]', e); return send(chatId, `❌ Could not list complaints: ${esc(e.message)}`).catch(() => {}) }
    }
    if (action === 'botservers') {
      const list = Object.values(db.data.servers)
      if (!list.length) return send(chatId, '🖥 No servers created through the bot yet.')
      const lines = list.map((x, i) => `${i + 1}. <b>${esc(x.name)}</b> (${esc(x.identifier || '')})\n   👤 User <code>${esc(x.telegramId)}</code> · ${PLANS[x.planId]?.name || esc(x.planId || 'plan')} · ${esc(x.status || '-')}\n   📅 ${String(x.createdAt).slice(0, 10)} · Expires: ${x.expiresAt ? String(x.expiresAt).slice(0, 10) : 'never'}`)
      return sendChunked(chatId, `🖥 <b>Servers created through the bot (${list.length})</b>\n<i>Manual panel servers are not listed.</i>`, lines)
    }
    if (action === 'allservers') {
      try {
        const list = await panel.listServers()
        if (!list.length) return send(chatId, '🌐 No servers in the panel.')
        const botIds = new Set(Object.values(db.data.servers).map((x) => x.panelServerId))
        const lines = list.map((x, i) => {
          const lim = x.limits || {}
          const mem = lim.memory ? `${Math.round(lim.memory / 1024 * 10) / 10}GB` : '∞'
          const disk = lim.disk ? `${Math.round(lim.disk / 1024 * 10) / 10}GB` : '∞'
          const owner = x.relationships?.user?.attributes?.username || x.user
          return `${i + 1}. <b>${esc(x.name)}</b> (${esc(x.identifier || '')}) ${botIds.has(x.id) ? '🤖' : '✋'}\n   👤 ${esc(owner)} · RAM ${mem} · Disk ${disk} · CPU ${lim.cpu || '∞'}%${x.suspended ? ' · ⏸ suspended' : ''}`
        })
        return sendChunked(chatId, `🌐 <b>All Servers in panel (${list.length})</b>\n🤖 = created by bot · ✋ = manual`, lines)
      } catch (e) { return send(chatId, `❌ Could not list panel servers: ${esc(e.message)}`) }
    }
    if (action === 'users') {
      try {
        const list = Object.values(db.data.users || {}).filter(Boolean)
        const verified = list.filter((x) => x.joinedVerified).length
        const banned = Object.keys(db.data.bans || {}).length
        const lines = [...list].reverse().map((x) => `👤 ${esc(x.firstName || 'User')} (@${esc(x.username || '-')}) <code>${esc(x.id || '')}</code>${x.joinedVerified ? ' ✅' : ''}`)
        const header = `👥 <b>Users</b>\n\n📊 Total ever accessed: <b>${list.length}</b>\n✅ Verified joined: ${verified}\n⭐ Premium: ${(db.data.premiums || []).length} · 👑 Owners: ${(db.data.owners || []).length + 1} · 🛡 Admins: ${(db.data.admins || []).length}\n🚫 Banned: ${banned}\n🖥 Bot servers: ${Object.keys(db.data.servers || {}).length}\n\n<b>Users (newest first):</b>`
        return await sendChunked(chatId, header, lines.length ? lines : ['None yet.'])
      } catch (e) { console.error('[admin:users]', e); return send(chatId, `❌ Could not list users: ${esc(e.message)}`).catch(() => {}) }
    }
    if (action === 'allusers') {
      try {
        const users = (await panel.listUsers()) || []
        const botTg = new Set(Object.keys(db.data.users).map(String))
        const lines = users.map((pu, i) => {
          const srv = pu.relationships?.servers?.data?.length ?? '?'
          const tg = pu.external_id ? String(pu.external_id) : ''
          return `${i + 1}. 👤 <b>${esc(pu.username)}</b> (#${pu.id})${pu.root_admin ? ' 👑 root' : ''}\n   ${esc(pu.email || '')} · ${srv} server(s)${tg ? ` · TG <code>${tg}</code>${botTg.has(tg) ? ' 🤖' : ''}` : ' · ✋ manual'}`
        })
        return sendChunked(chatId, `👥 <b>All Users in panel (${users.length})</b>\n🤖 = from bot · ✋ = manual`, lines.length ? lines : ['None.'])
      } catch (e) { console.error('[admin:allusers]', e); return send(chatId, `❌ Could not list panel users: ${esc(e.message)}`).catch(() => {}) }
    }
    if (action === 'addprem' || action === 'addowner') {
      if (!isOwner(u.id)) return send(chatId, 'Only an owner can add premium/owners.')
      pending.set(u.id, { action })
      return send(chatId, action === 'addprem' ? '⭐ Send the <b>user Telegram ID</b> to make Premium (can create servers free, cannot sell):' : '👑 Send the <b>user Telegram ID</b> to make Owner (can create + sell + admin):')
    }
    if (action === 'deleteserver') { pending.set(u.id, { action: 'deleteUser' }); return send(chatId, '🗑️ Send the <b>user Telegram ID</b> whose server you want to delete:') }
    if (action === 'issue') { pending.set(u.id, { action: 'issue' }); return send(chatId, '🎁 Send: <code>telegram_id plan</code> e.g. <code>123456789 monthly</code> or <code>123456789 lifetime 4096 10240 200</code> (RAM disk CPU optional).') }
    if (action === 'orders') {
      const pendingOrders = Object.values(db.data.orders).filter((o) => o.status === 'pending')
      if (!pendingOrders.length) return send(chatId, '🧾 No pending orders.')
      for (const o of pendingOrders) await send(chatId, `🧾 ${o.id} · user ${o.telegramId} · ${PLANS[o.planId].name} $${o.amountUsd.toFixed(2)}\nProof: ${esc(o.proof || '-')}`, kb([[btn('✅ Approve', `approve:${o.id}`), btn('❌ Reject', `reject:${o.id}`)]]))
      return
    }
    if (action === 'admins') {
      const list = [...new Set([cfg.ownerId, ...db.data.admins])].map((id) => `${id}${String(id) === String(cfg.ownerId) ? ' (owner)' : ''}`).join('\n')
      return send(chatId, `👑 <b>Admins</b>\n${esc(list)}\n\nOwner commands: /addadmin ID · /deladmin ID`)
    }
    if (action === 'banned') {
      const list = Object.entries(db.data.bans).map(([id, b]) => `${id} — ${b.reason || 'no reason'}`).join('\n') || 'None'
      return send(chatId, `🚫 <b>Banned</b>\n${esc(list)}\n\n/ban ID reason · /unban ID`)
    }
    if (action === 'setup') {
      if (!isOwner(u.id)) return send(chatId, 'Only the owner can change setup.')
      pending.set(u.id, { action: 'setup', step: 'panelUrl', values: {} })
      return send(chatId, `⚙️ Setup\nCurrent panel: ${esc(cfg.panelUrl || 'not set')} · key ${cfg.panelApiKey ? mask(cfg.panelApiKey) : 'not set'}\n\nSend panel URL (or "keep"): `)
    }
    if (action === 'broadcast') { pending.set(u.id, { action: 'broadcast' }); return send(chatId, '📣 Send the broadcast message text:') }
  }
  async function setupStep(chatId, u, state, text) {
    const steps = [
      ['panelUrl', 'Send Application API key (or "keep"):'],
      ['panelApiKey', 'Send egg ID (number, or "keep"):'],
      ['eggId', 'Send nest ID (number, or "keep"):'],
      ['nestId', 'Send location ID (number, or "keep"):'],
      ['locationId', 'Send payment info shown to buyers (or "keep"):'],
      ['paymentInfo', null]
    ]
    const idx = steps.findIndex(([k]) => k === state.step)
    if (text.toLowerCase() !== 'keep') {
      state.values[state.step] = ['eggId', 'nestId', 'locationId'].includes(state.step) ? Number(text) || null : text.replace(/\/+$/, '')
    }
    const next = steps[idx + 1]
    if (!next) {
      Object.assign(cfg, state.values)
      saveFileConfig(cfg)
      pending.delete(u.id)
      let note = ''
      try { await panel.validate(); note = '✅ Panel API validated.' } catch (e) { note = `⚠️ Panel check: ${e.message}` }
      return send(chatId, `⚙️ Setup saved.\nPanel: ${esc(cfg.panelUrl)}\n${note}`)
    }
    state.step = next[0]
    return send(chatId, next[1])
  }


  const MANUAL = [
    ['📖 <b>Manual 1/6 — Getting your panel</b>', '1️⃣ Tap 🛒 Buy Panel, choose Monthly ($1.50) or Lifetime ($10).\n2️⃣ Enter your server name (or auto).\n3️⃣ Choose panel password (min 8) or auto.\n4️⃣ Pay M-Pesa (enter your number, send exact KES to 0703247129) or PayPal.\n5️⃣ Send confirmation code/screenshot.\n6️⃣ Admin approves → bot DMs your panel link, username + password. Save them!'],
    ['📖 <b>Manual 2/6 — Login & console</b>', '1️⃣ Open panel link, login with username + password from bot.\n2️⃣ Tap your server name.\n3️⃣ Console tab = live logs + commands. Type commands at bottom, press Enter.\n4️⃣ Start = turn on, Restart = reboot, Stop = turn off, Kill = force stop if stuck.\n5️⃣ Wait for "running" / your bot online message before testing.'],
    ['📖 <b>Manual 3/6 — Uploading files</b>', '1️⃣ Files tab → Upload → choose zip from phone/PC.\n2️⃣ Tap ⋮ on zip → Unarchive/Unzip.\n3️⃣ Make sure package.json is in root (not inside a folder). If inside folder, move files out.\n4️⃣ Edit files: tap file name → edit → Save.\n5️⃣ Delete old files before uploading new version to avoid conflicts.\n⚠️ Never share session/auth files or .env with anyone.'],
    ['📖 <b>Manual 4/6 — Startup & settings</b>', '1️⃣ Startup tab shows start command (npm start).\n2️⃣ Your package.json must have "start" script, e.g. node index.js.\n3️⃣ Settings tab: rename server, reinstall (⚠️ reinstall wipes files), change password in Account settings.\n4️⃣ Databases/Backups tabs if your plan includes them: create backup before big changes.\n5️⃣ Network tab shows your IP:port allocation.'],
    ['📖 <b>Manual 5/6 — WhatsApp/Telegram bots</b>', 'WhatsApp: start server, watch console for pairing code/QR, enter in WhatsApp → Linked devices. Keep session folder safe; deleting it = pair again.\nTelegram: put bot token in config/.env, restart, check console for polling/online. Only ONE server per token, else 409 conflict.\nIf bot silent: check console errors, restart, check RAM/disk not full.'],
    ['📖 <b>Manual 6/6 — Renew, expiry & help</b>', 'Monthly: bot warns 3 days before expiry, suspends on expiry. Renew in 🖥 My Servers → Renew, pay, admin approves, server restored. Lifetime never expires.\nRules: no spam/abuse/mining, respect RAM/disk limits, backups are your responsibility.\nStuck? Screenshot console error + send to admin. Include server name + what you did.']
  ]

  async function runWaCheck(chatId, number) {
    await send(chatId, '⏳ Checking WhatsApp number…')
    try {
      const r = await waCheck.checkNumber(number)
      const n = `+${r.digits}`
      if (r.status === 'running') return send(chatId, `✅ <b>${n}</b>\n🟢 <b>RUNNING</b> — on WhatsApp and active.${r.about ? `\n📝 About: ${esc(r.about)}` : ''}`)
      if (r.status === 'likely-banned') return send(chatId, `🚫 <b>${n}</b>\n🔴 <b>LIKELY BANNED</b> — registered but profile/devices gone (ban signature).`)
      if (r.status === 'not-on-whatsapp') return send(chatId, `❌ <b>${n}</b>\n⚪ <b>NOT ON WHATSAPP</b> — no account (or fully banned/removed).`)
      if (r.status === 'no-session' || r.status === 'offline') return send(chatId, '⚠️ Checker not paired yet. Owner: send <code>/pairchecker +2547XXXXXXXX</code> with a spare WhatsApp number to activate checking.')
      if (r.status === 'invalid') return send(chatId, '⚠️ Invalid number. Use country code, e.g. +254712345678')
      return send(chatId, `❌ Check failed: ${esc(r.error || r.status)}`)
    } catch (e) { return send(chatId, `❌ Check failed: ${esc(e.message)}`) }
  }
  async function handleCallback(cb) {
    const from = cb.from
    const u = user(from)
    const chatId = cb.message?.chat?.id || from.id
    await tg.call('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {})
    if (isBanned(u.id) && !isAdmin(u.id)) return send(chatId, t(langOf(u), 'banned'))
    const data = String(cb.data || '')
    if (data.startsWith('lang:')) {
      const code = data.slice(5)
      if (isLanguage(code)) { u.lang = code; db.save(); return gateOrMenu(chatId, u) }
      return
    }
    if (!u.lang && !isAdmin(u.id)) return askLanguage(chatId, u)
    if (data === 'verifyjoin') {
      const joined = await checkJoined(u)
      if (joined) { u.joinedVerified = true; db.save(); await send(chatId, '✅ Verified! Welcome 🎉'); return sendMenu(chatId, u) }
      if (joined === null) { u.joinedVerified = true; db.save(); await send(chatId, '✅ Welcome 🎉'); return sendMenu(chatId, u) }
      await send(chatId, '⚠️ Not detected yet — join the group + follow the channel, then tap Verify again.')
      return askJoin(chatId, u)
    }
    if (!u.joinedVerified && !isAdmin(u.id)) return gateOrMenu(chatId, u)
    if (data === 'menu') return sendMenu(chatId, u)
    if (data === 'premcreate') {
      if (!isPremium(u.id)) return send(chatId, '⭐ Premium only. Ask an owner to add you.')
      const orderId = `ord${++db.data.counters.order}`
      if (!isAdmin(u.id) && Object.values(db.data.servers).some((x) => String(x.telegramId) === String(u.id) && x.planId === 'lifetime')) return send(chatId, '⭐ Premium includes <b>1 free server</b> — you already have one. Buy another plan or ask an admin.')
      db.data.orders[orderId] = { id: orderId, telegramId: u.id, planId: 'lifetime', amountUsd: 0, status: 'premium', createdAt: new Date().toISOString() }
      db.save(); pending.set(u.id, { action: 'serverName', orderId, premium: true })
      return send(chatId, '⭐ <b>Premium server</b> — free lifetime\n\n🖥 What should your <b>server name</b> be? Send a name, or <code>auto</code>:')
    }
    if (data === 'claim') return startClaim(chatId, u)
    if (data === 'complaint') return startComplaint(chatId, u)
    if (data.startsWith('complaint:cat:')) {
      const category = data.slice('complaint:cat:'.length)
      if (!COMPLAINT_CATEGORIES[category]) return startComplaint(chatId, u)
      pending.set(u.id, { action: 'complaintText', category })
      return send(chatId, `🆘 <b>${esc(COMPLAINT_CATEGORIES[category])}</b>\n\nDescribe the problem: what happened, any error message, and your server name if you have one. Send it as one message:`)
    }
    if (data.startsWith('resolvecomplaint:')) return resolveComplaint(chatId, u, data.slice('resolvecomplaint:'.length))
    if (data === 'buy') return startBuy(chatId, u)
    if (data.startsWith('pay:')) { const [, oid, method] = data.split(':'); return choosePayment(chatId, u, oid, method) }
    if (data.startsWith('plan:')) return choosePlan(chatId, u, data.slice(5))
    if (data.startsWith('renew:')) {
      const s = db.data.servers[data.slice(6)]
      if (s && s.telegramId === u.id) return choosePlan(chatId, u, 'monthly', s.id)
      return
    }
    if (data === 'myservers') return myServers(chatId, u)
    if (data === 'getid') return getId(chatId, from, u)
    if (data === 'language') return askLanguage(chatId, u)
    if (data === 'recent') return send(chatId, '🎬 <b>Recent releases</b>\n\nWhat do you want to check?', kb([
      [btn('🎥 Movies', 'recent:movie'), btn('📺 TV Shows', 'recent:tv')],
      [btn('🍿 Series', 'recent:series')],
      [btn(t(langOf(u), 'back'), 'menu')]
    ]))
    if (data.startsWith('recent:')) {
      const kind = data.slice(7)
      const label = { movie: '🎥 Latest Movies', tv: '📺 TV Shows Today', series: '🍿 Recent Series' }[kind] || '🎬 Recent'
      await send(chatId, `${label} — loading…`)
      try {
        const items = await moviesLib.recent(kind, 10)
        if (!items.length) return send(chatId, 'Nothing found right now, try again later.')
        const lines = items.map((x, i) => `${i + 1}. <b>${esc(x.title)}</b>${x.year ? ` (${x.year})` : ''}${x.genre ? ` · ${esc(x.genre)}` : ''}${x.extra ? ` · ${esc(x.extra)}` : ''}${x.link ? `\n   ${esc(x.link)}` : ''}`)
        return send(chatId, `${label}\n\n${lines.join('\n')}`, kb([[btn('🎥 Movies', 'recent:movie'), btn('📺 TV', 'recent:tv'), btn('🍿 Series', 'recent:series')], [btn(t(langOf(u), 'back'), 'menu')]]))
      } catch (e) { return send(chatId, `❌ Could not load recent ${kind}: ${esc(e.message)}`) }
    }
    if (data.startsWith('manual:')) {
      const page = Math.min(Math.max(Number(data.slice(7)) || 0, 0), MANUAL.length - 1)
      const [title, body] = MANUAL[page]
      const rows = []
      const nav = []
      if (page > 0) nav.push(btn('⬅️ Prev', `manual:${page - 1}`))
      if (page < MANUAL.length - 1) nav.push(btn('Next ➡️', `manual:${page + 1}`))
      if (nav.length) rows.push(nav)
      rows.push([btn(t(langOf(u), 'back'), 'menu')])
      return send(chatId, `${title}\n\n${body}`, kb(rows))
    }
    if (data === 'wacheck') { pending.set(u.id, { action: 'wacheck' }); return send(chatId, '✅ <b>Check WhatsApp Number</b>\n\nSend the number with country code, e.g. <code>+254712345678</code>') }
    if (data === 'music') { pending.set(u.id, { action: 'music' }); return send(chatId, `🎵 ${t(langOf(u), 'askSong')}`) }
    if (data === 'chatbot') {
      u.chatbot = !u.chatbot; db.save()
      return send(chatId, u.chatbot ? t(langOf(u), 'chatAsk') : t(langOf(u), 'chatOff'))
    }
    if (data === 'help') return send(chatId, `❓ <b>Help</b>\n/start menu · /claim free server · /complaint report a problem · /buy plans · /myservers · /music song · /id · /language\nPlans: Monthly $1.50 · Lifetime $10\nAdmins approve payments, then your panel is created automatically.`, kb([[btn(t(langOf(u), 'back'), 'menu')]]))
    if (data.startsWith('delserver:')) { if (!isAdmin(u.id)) return send(chatId, 'Admins only.'); return deleteServerRecord(chatId, u, data.slice(10)) }
    if (data === 'admin' || data.startsWith('admin:')) {
      if (!isAdmin(u.id)) return send(chatId, 'Admins only.')
      if (data === 'admin') return send(chatId, '👑 <b>Admin panel</b>', adminKeyboard(u))
      try { return await handleAdminAction(chatId, u, data.slice(6)) } catch (e) { console.error('[admin callback]', data, e); return send(chatId, `❌ Admin action failed: ${esc(e.message)}`).catch(() => {}) }
    }
    if (data.startsWith('approve:') || data.startsWith('reject:')) {
      if (!isAdmin(u.id)) return send(chatId, 'Admins only.')
      const orderId = data.split(':')[1]
      const order = db.data.orders[orderId]
      if (!order) return send(chatId, 'Order not found.')
      if (data.startsWith('reject:')) {
        order.status = 'rejected'; db.save()
        await send(order.telegramId, '❌ Your payment was not approved. Contact an admin if this is a mistake.').catch(() => {})
        return send(chatId, `❌ Order ${orderId} rejected.`)
      }
      try {
        if (order.renewServerId && db.data.servers[order.renewServerId]) {
          const s = db.data.servers[order.renewServerId]
          s.expiresAt = expiryFor('monthly', Math.max(Date.now(), new Date(s.expiresAt || 0).getTime()))
          s.status = 'active'; s.warnedAt = null
          order.status = 'approved'; db.save()
          await panel.unsuspend(s.panelServerId).catch(() => {})
          await send(order.telegramId, `✅ Renewed! <b>${esc(s.name)}</b> now expires ${new Date(s.expiresAt).toUTCString()}.`).catch(() => {})
          return send(chatId, `✅ Renewal ${orderId} approved.`)
        }
        const record = await provision({ telegramId: order.telegramId, planId: order.planId, orderId })
        return send(chatId, `✅ Order ${orderId} approved. Server ${esc(record.name)} created for ${order.telegramId}.`)
      } catch (e) {
        return send(chatId, `❌ Provisioning failed: ${esc(e.message)}\nOrder stays pending — fix setup, then approve again.`)
      }
    }
  }

  async function handleMessage(msg) {
    const from = msg.from
    if (!from || from.is_bot) return
    const u = user(from)
    const chatId = msg.chat.id
    const text = String(msg.text || msg.caption || '').trim()
    if (rateLimited(u.id) && !isAdmin(u.id)) return send(chatId, t(langOf(u), 'rateLimited')).catch(() => {})
    if (isBanned(u.id) && !isAdmin(u.id)) return send(chatId, `${t(langOf(u), 'banned')}${db.data.bans[u.id]?.reason ? `\nReason: ${esc(db.data.bans[u.id].reason)}` : ''}`)
    const [cmdRaw, ...args] = text.split(/\s+/)
    const cmd = (cmdRaw || '').toLowerCase().replace(/@\w+$/, '')

    // Admin commands first (work even before language choice for owner setup)
    if (['/addadmin','/deladmin','/addprem','/delprem','/addowner','/delowner'].includes(cmd)) {
      if (!isOwner(u.id)) return send(chatId, 'Only the owner can manage admins.')
      const target = args[0]
      if (!/^\d+$/.test(target || '')) return send(chatId, `Usage: ${cmd} telegram_id`)
      const lists = { '/addadmin': db.data.admins, '/addprem': db.data.premiums, '/addowner': db.data.owners }
      if (lists[cmd]) { if (!lists[cmd].includes(target)) lists[cmd].push(target) }
      else if (cmd === '/deladmin') db.data.admins = db.data.admins.filter((x) => x !== target)
      else if (cmd === '/delprem') db.data.premiums = db.data.premiums.filter((x) => x !== target)
      else if (cmd === '/delowner') db.data.owners = db.data.owners.filter((x) => x !== target)
      db.save()
      return send(chatId, `✅ ${cmd} ${target} done.`)
    }
    if (cmd === '/ban' || cmd === '/unban') {
      if (!isAdmin(u.id)) return send(chatId, 'Admins only.')
      const target = args[0] || (msg.reply_to_message?.from?.id ? String(msg.reply_to_message.from.id) : '')
      if (!/^\d+$/.test(target || '')) return send(chatId, `Usage: ${cmd} telegram_id [reason] (or reply to their message)`)
      if (isOwner(target)) return send(chatId, 'You cannot ban the owner.')
      if (cmd === '/ban') db.data.bans[target] = { reason: args.slice(1).join(' '), by: u.id, at: new Date().toISOString() }
      else delete db.data.bans[target]
      db.save()
      await send(target, cmd === '/ban' ? '🚫 You have been banned from this bot.' : '✅ You have been unbanned.').catch(() => {})
      return send(chatId, cmd === '/ban' ? `🚫 Banned ${target}` : `✅ Unbanned ${target}`)
    }
    if (cmd === '/issue') {
      if (!isAdmin(u.id)) return send(chatId, 'Admins only.')
      const [target, planId, ram, disk, cpu] = args
      if (!/^\d+$/.test(target || '') || !PLANS[planId]) return send(chatId, 'Usage: /issue telegram_id monthly|lifetime [ram disk cpu]')
      try {
        const resources = ram ? { memory: Number(ram), disk: Number(disk || 5120), cpu: Number(cpu || 100) } : null
        const record = await provision({ telegramId: target, planId, resources, issuedBy: u.id })
        return send(chatId, `🎁 Issued ${esc(record.name)} to ${target} (${PLANS[planId].name}).`)
      } catch (e) { return send(chatId, `❌ Issue failed: ${esc(e.message)}`) }
    }
    if (cmd === '/setup') {
      if (!isOwner(u.id)) return send(chatId, 'Only the owner can change setup.')
      return handleAdminAction(chatId, u, 'setup')
    }
    if (cmd === '/allservers') { if (!isAdmin(u.id)) return send(chatId, 'Admins only.'); return handleAdminAction(chatId, u, 'allservers') }
    if (cmd === '/checkwa' || cmd === '/checkwhatsapp') { const num = text.split(/\s+/)[1]; if (!num) { pending.set(u.id, { action: 'wacheck' }); return send(chatId, '✅ Send the WhatsApp number with country code, e.g. +254712345678') } return runWaCheck(chatId, num) }
    if (cmd === '/pairchecker') { if (!isOwner(u.id)) return send(chatId, 'Owner only.'); const num = text.split(/\s+/)[1]; if (!num) return send(chatId, 'Usage: /pairchecker +2547XXXXXXXX (spare number)'); await send(chatId, '⏳ Requesting pairing code…'); try { const code = await waCheck.pairChecker(num); return send(chatId, code ? `🔗 Pairing code for checker <b>${esc(num)}</b>: <code>${esc(code)}</code>\nWhatsApp → Linked devices → Link with phone number → enter code.` : '✅ Checker already paired/connected.') } catch (e) { return send(chatId, `❌ Pairing failed: ${esc(e.message)}`) } }
    if (cmd === '/users') { if (!isAdmin(u.id)) return send(chatId, 'Admins only.'); return handleAdminAction(chatId, u, 'users') }
    if (cmd === '/allusers') { if (!isAdmin(u.id)) return send(chatId, 'Admins only.'); return handleAdminAction(chatId, u, 'allusers') }
    if (cmd === '/botservers') { if (!isAdmin(u.id)) return send(chatId, 'Admins only.'); return handleAdminAction(chatId, u, 'botservers') }
    if (cmd === '/complaints') { if (!isAdmin(u.id)) return send(chatId, 'Admins only.'); return handleAdminAction(chatId, u, 'complaints') }
    if (cmd === '/resolve') { if (!isAdmin(u.id)) return send(chatId, 'Admins only.'); if (!args[0]) return send(chatId, 'Usage: /resolve cmp1'); return resolveComplaint(chatId, u, args[0]) }
    if (cmd === '/admin') {
      if (!isAdmin(u.id)) return send(chatId, 'Admins only.')
      return send(chatId, '👑 <b>Admin panel</b>', adminKeyboard(u))
    }

    if (!u.lang && msg.chat.type === 'private') return askLanguage(chatId, u)
    if (!u.joinedVerified && !isAdmin(u.id) && msg.chat.type === 'private' && !text.startsWith('/id')) return gateOrMenu(chatId, u)

    const state = pending.get(u.id)
    if (state && msg.chat.type === 'private' && !text.startsWith('/')) {
      if (state.action === 'proof') {
        const proof = msg.photo ? `photo:${msg.photo[msg.photo.length - 1].file_id} ${text}` : text
        if (proof) return submitProof(msg, u, proof)
      }
      if (state.action === 'claimSize') return submitClaimSize(chatId, u, text)
      if (state.action === 'complaintText') return submitComplaint(chatId, u, state.category, text)
      if (state.action === 'serverName') return submitServerName(chatId, u, text)
      if (state.action === 'panelPassword') return submitPanelPassword(chatId, u, text)
      if (state.action === 'mpesaNumber') return submitMpesaNumber(chatId, u, text)
      if (state.action === 'wacheck') { pending.delete(u.id); return runWaCheck(chatId, text) }
      if (state.action === 'music') { pending.delete(u.id); return handleMusic(chatId, u, text) }
      if ((state.action === 'addprem' || state.action === 'addowner') && isOwner(u.id)) {
        pending.delete(u.id); const tid = text.trim()
        if (!/^\d+$/.test(tid)) return send(chatId, 'Send a numeric Telegram ID.')
        const list = state.action === 'addprem' ? db.data.premiums : db.data.owners
        if (!list.includes(tid)) list.push(tid)
        db.save()
        await send(tid, state.action === 'addprem' ? '⭐ You are now <b>Premium</b>! Use ⭐ Create Server in the menu to create servers free.' : '👑 You are now an <b>Owner</b>! You can create, sell and admin.').catch(() => {})
        return send(chatId, state.action === 'addprem' ? `⭐ Premium added: <code>${tid}</code>` : `👑 Owner added: <code>${tid}</code>`)
      }
      if (state.action === 'deleteUser' && isAdmin(u.id)) { pending.delete(u.id); const tid = text.trim(); if (!/^\d+$/.test(tid)) return send(chatId, 'Send a numeric Telegram ID.'); return promptDeleteByUser(chatId, u, tid) }
      if (state.action === 'issue' && isAdmin(u.id)) {
        pending.delete(u.id)
        return handleMessage({ ...msg, text: `/issue ${text}` })
      }
      if (state.action === 'setup' && isOwner(u.id)) return setupStep(chatId, u, state, text)
      if (state.action === 'broadcast' && isAdmin(u.id)) {
        pending.delete(u.id)
        let sent = 0
        for (const id of Object.keys(db.data.users)) { try { await send(id, `📣 ${esc(text)}`); sent++ } catch {} }
        return send(chatId, `📣 Broadcast sent to ${sent} users.`)
      }
    }
    if (msg.photo && state?.action === 'proof') return submitProof(msg, u, `photo:${msg.photo[msg.photo.length - 1].file_id} ${text}`)

    switch (cmd) {
      case '/start': case '/menu': return sendMenu(chatId, u)
      case '/buy': return startBuy(chatId, u)
      case '/claim': return startClaim(chatId, u)
      case '/complaint': case '/complaints-user': return startComplaint(chatId, u)
      case '/myservers': return myServers(chatId, u)
      case '/id': case '/getid': return getId(chatId, from, u)
      case '/language': return askLanguage(chatId, u)
      case '/music': case '/song': case '/play': {
        const q = args.join(' ')
        if (!q) { pending.set(u.id, { action: 'music' }); return send(chatId, `🎵 ${t(langOf(u), 'askSong')}`) }
        return handleMusic(chatId, u, q)
      }
      case '/chatbot': case '/chat': {
        const q = args.join(' ')
        if (!q) { u.chatbot = !u.chatbot; db.save(); return send(chatId, u.chatbot ? t(langOf(u), 'chatAsk') : t(langOf(u), 'chatOff')) }
        const { answer } = await chatbot.askChatbot(q)
        return send(chatId, esc(answer.slice(0, 3500)))
      }
      case '/help': return handleCallback({ id: 'x', from, message: msg, data: 'help' })
      default: break
    }
    if (msg.chat.type === 'private' && text) {
      if (u.chatbot) {
        try {
          const { answer } = await chatbot.askChatbot(text)
          return send(chatId, esc(answer.slice(0, 3500)))
        } catch { return send(chatId, '🤖 Chatbot is unavailable right now.') }
      }
      return sendMenu(chatId, u)
    }
  }

  async function init() {
    me = await tg.call('getMe')
    await tg.call('deleteWebhook', { drop_pending_updates: false }).catch(() => {})
    await tg.call('setMyCommands', { commands: [
      { command: 'start', description: 'Open menu' }, { command: 'buy', description: 'Buy a panel' }, { command: 'claim', description: 'Claim free server (max 5)' },
      { command: 'complaint', description: 'Report a problem' }, { command: 'myservers', description: 'My servers' }, { command: 'music', description: 'Get a song audio+video' },
      { command: 'id', description: 'Get my ID' }, { command: 'language', description: 'Change language' },
      { command: 'chatbot', description: 'Toggle chatbot' }, { command: 'admin', description: 'Admin panel' }
    ] }).catch(() => {})
    return me
  }
  return { handleMessage, handleCallback, init, checkExpiry, provision, isAdmin, isOwner, get me() { return me } }
}
module.exports = { createBot, MENU_IMAGES, BOT_NAME }
