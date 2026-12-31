'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { PLANS, expiryFor, isExpired, expiringSoon } = require('../src/lib/plans')
const { LANGUAGES, t, isLanguage } = require('../src/lib/i18n')
const { createDb } = require('../src/lib/db')
const { createBot } = require('../src/bot')
const { bestMediaLink, sniffAudio } = require('../src/lib/music')
const { askChatbot, fallbackAnswer } = require('../src/lib/chatbot')
const { parseIds, mergeConfig, mask, createConsoleTheme, ensureConfig } = require('../src/lib/config')

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-reseller-'))
  const db = createDb(path.join(dir, 'db.json'))
  const cfg = { ownerId: '1', adminIds: ['1'], panelUrl: 'https://panel.example.com', panelApiKey: 'k', paymentInfo: 'M-Pesa 0700', plans: {} }
  const sent = []
  let serverSeq = 0
  const tg = {
    call: async (method, params) => {
      if (params?.text && params.text.length > 4096) throw new Error('Bad Request: message is too long')
      sent.push({ method, params })
      if (method === 'getMe') return { id: 99, username: 'TylorWhiteResellerBot' }
      if (method === 'getChatMember') return { status: 'member' }
      if (method === 'getUserProfilePhotos') return { photos: [[{ file_id: 'small' }, { file_id: 'big' }]] }
      return {}
    },
    callForm: async (method, fields) => { sent.push({ method, params: fields }); return {} }
  }
  const panel = {
    configured: () => true,
    validate: async () => ({ ok: true }),
    ensureUser: async ({ telegramId }) => ({ user: { id: 7, username: `tg${telegramId}`, email: `tg${telegramId}@tylorwhite.local` }, password: 'secret-pass', created: true }),
    createServer: async ({ name }) => ({ id: ++serverSeq, identifier: `abc${serverSeq}`, name }),
    suspend: async () => {}, unsuspend: async () => {},
    listUsers: async () => Array.from({ length: 200 }, (_, i) => ({ id: i + 1, username: 'paneluser' + i, email: `user${i}@example.com`, root_admin: i === 0, external_id: i < 3 ? String(1000 + i) : null, relationships: { servers: { data: [{}] } } })),
    listServers: async () => []
  }
  const bot = createBot({ tg, db, cfg, panel, music: { getSong: async () => ({ track: { title: 'Song', artist: 'Artist', url: 'https://youtu.be/x' }, audio: { buffer: Buffer.alloc(10), mime: 'audio/mpeg' }, video: { buffer: Buffer.alloc(10) } }) }, chatbot: { askChatbot: async () => ({ answer: 'hello from bot' }) } })
  return { bot, db, cfg, sent }
}
const msg = (id, text, extra = {}) => ({ message_id: 1, from: { id, first_name: 'User' + id, username: 'user' + id }, chat: { id, type: 'private' }, text, ...extra })

test('plans and expiry', () => {
  assert.equal(PLANS.monthly.priceUsd, 1.5)
  assert.equal(PLANS.lifetime.priceUsd, 10)
  assert.equal(expiryFor('lifetime'), null)
  const exp = expiryFor('monthly', 0)
  assert.equal(new Date(exp).getTime(), 30 * 86400000)
  assert.equal(isExpired({ status: 'active', expiresAt: new Date(Date.now() - 1000).toISOString() }), true)
  assert.equal(expiringSoon({ status: 'active', expiresAt: new Date(Date.now() + 86400000).toISOString() }), true)
})

test('languages: 25 with fallback', () => {
  assert.equal(LANGUAGES.length, 25)
  assert.equal(isLanguage('sw'), true)
  assert.match(t('sw', 'buy'), /Nunua/)
  assert.equal(t('sw', 'menuText'), t('en', 'menuText')) // fallback
})

test('config parsing and masking', () => {
  assert.deepEqual(parseIds('1, 2 2,abc'), ['1', '2'])
  const cfg = mergeConfig({ ownerId: '5' }, { adminIds: [], telegramToken: '', plans: {} })
  assert.equal(cfg.ownerId, '5')
  assert.ok(!mask('123456:abcdefghijklmnopqrstuvwxyz').includes('mnopqrst'))
})

test('neon setup theme respects NO_COLOR and non-TTY, FORCE_COLOR/panel enables', () => {
  assert.equal(createConsoleTheme({ env: {}, stream: { isTTY: false } }).enabled, false)
  assert.equal(createConsoleTheme({ env: { NO_COLOR: '1', FORCE_COLOR: '1' }, stream: { isTTY: true } }).enabled, false)
  assert.equal(createConsoleTheme({ env: { FORCE_COLOR: '0' }, stream: { isTTY: true } }).enabled, false)
  assert.equal(createConsoleTheme({ env: { FORCE_COLOR: '1' }, stream: { isTTY: false } }).enabled, true)
  assert.equal(createConsoleTheme({ env: { P_SERVER_UUID: 'abc' }, stream: { isTTY: false } }).enabled, true)
  const plain = createConsoleTheme({ env: {}, stream: { isTTY: false } })
  assert.ok(!plain.prompt('Enter Telegram Bot Token:').includes('\x1b['))
  const neon = createConsoleTheme({ env: { FORCE_COLOR: '1' }, stream: { isTTY: false } })
  assert.match(neon.prompt('Enter Telegram Bot Token:'), /\x1b\[1;92mEnter Telegram Bot Token:/)
  assert.match(neon.banner().join('\n'), /\x1b\[1;95m.*TYLORWHITE TELEGRAM DISPATCHER/)
})

test('first-init prompts token then owner ID, then panel/API/payment, neon styled', async () => {
  const answers = ['123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcd', '7178533957', '', 'panel-key', 'M-Pesa 0700']
  const questions = []
  const lines = []
  let saved = null
  const cfg = await ensureConfig({
    ask: async (q) => { questions.push(q); return answers.shift() },
    fileCfg: {},
    envCfg: { telegramToken: '', ownerId: '', adminIds: [], panelUrl: '', panelApiKey: '', nestId: 1, eggId: 15, locationId: 1, nodeId: 1, paymentInfo: '', plans: {} },
    save: (value) => { saved = value },
    output: (line) => lines.push(String(line)),
    theme: createConsoleTheme({ env: { FORCE_COLOR: '1' }, stream: { isTTY: false } })
  })
  const plainQuestions = questions.map((q) => q.replace(/\x1b\[[0-9;]*m/g, ''))
  assert.match(plainQuestions[0], /^Enter Telegram Bot Token: ▌/)
  assert.match(plainQuestions[1], /^Enter Owner\/Admin ID: ▌/)
  assert.match(plainQuestions[2], /Pterodactyl Panel URL/)
  assert.match(plainQuestions[3], /Application API Key/)
  assert.match(plainQuestions[4], /Payment Info/)
  assert.ok(questions.every((q) => q.includes('\x1b[1;92m')))
  const out = lines.join('\n')
  assert.match(out, /\[.* INFO\].*Initializing environment/)
  assert.match(out, /\[.* SUCCESS\].*Connected to local configuration/)
  assert.match(out, /TYLORWHITE TELEGRAM DISPATCHER/)
  assert.match(out, /\[SYSTEM\].*Status: SETUP/)
  assert.match(out, /\[.* WARN\].*No bot token found/)
  assert.equal(cfg.ownerId, '7178533957')
  assert.equal(cfg.panelUrl, 'https://panel.sparta28-panel.boxd.sh')
  assert.equal(saved.panelApiKey, 'panel-key')
})

test('first interaction asks language, then menu with images and add buttons', async () => {
  const { bot, sent } = harness()
  await bot.init()
  await bot.handleMessage(msg(10, '/start'))
  assert.match(sent.at(-1).params.text, /language/i)
  await bot.handleCallback({ id: 'c1', from: { id: 10, first_name: 'A' }, message: { chat: { id: 10 } }, data: 'lang:sw' })
  // already a channel member -> gate auto-skips straight to menu
  const menu = sent.at(-1)
  assert.equal(menu.method, 'sendPhoto')
  assert.match(menu.params.photo, /image2url|catbox/)
  const flat = JSON.stringify(menu.params.reply_markup)
  assert.match(flat, /startgroup=true/)
  assert.match(flat, /startchannel=true/)
  assert.match(flat, /Nunua/)
})

test('buy flow: proof, approve provisions once (idempotent)', async () => {
  const { bot, db, sent } = harness()
  await bot.init()
  await bot.handleCallback({ id: 'c', from: { id: 20, first_name: 'Buyer' }, message: { chat: { id: 20 } }, data: 'lang:en' })
  await bot.handleCallback({ id: 'c', from: { id: 20, first_name: 'Buyer' }, message: { chat: { id: 20 } }, data: 'verifyjoin' })
  await bot.handleCallback({ id: 'c', from: { id: 20, first_name: 'Buyer' }, message: { chat: { id: 20 } }, data: 'plan:monthly' })
  assert.match(sent.at(-1).params.text, /server name/)
  await bot.handleMessage(msg(20, 'My Cool Server'))
  assert.match(sent.at(-1).params.text, /panel password/)
  await bot.handleMessage(msg(20, 'mypassword123'))
  assert.match(sent.at(-1).params.text, /Choose payment method/)
  await bot.handleCallback({ id: 'c', from: { id: 20, first_name: 'Buyer' }, message: { chat: { id: 20 } }, data: 'pay:ord1:mpesa' })
  assert.match(sent.at(-1).params.text, /Enter your M-Pesa phone number/)
  await bot.handleMessage(msg(20, '0712345678'))
  assert.match(sent.at(-1).params.text, /KES 195/)
  assert.match(sent.at(-1).params.text, /0703247129/)
  await bot.handleMessage(msg(20, 'paid, code ABC123'))
  const order = Object.values(db.data.orders)[0]
  assert.equal(order.status, 'pending')
  await bot.handleCallback({ id: 'c', from: { id: 1, first_name: 'Owner' }, message: { chat: { id: 1 } }, data: `approve:${order.id}` })
  assert.equal(order.status, 'approved')
  assert.equal(Object.keys(db.data.servers).length, 1)
  // double approve must not create a second server
  await bot.handleCallback({ id: 'c', from: { id: 1, first_name: 'Owner' }, message: { chat: { id: 1 } }, data: `approve:${order.id}` })
  assert.equal(Object.keys(db.data.servers).length, 1)
  const delivery = sent.find((s) => String(s.params?.text || '').includes('Your panel is ready'))
  assert.ok(delivery)
  assert.match(delivery.params.text, /mypassword123|secret-pass/)
})

test('admin management, ban/unban, issue at will', async () => {
  const { bot, db, sent } = harness()
  await bot.init()
  await bot.handleMessage(msg(2, '/addadmin 3')) // not owner
  assert.equal(db.data.admins.includes('3'), false)
  await bot.handleMessage(msg(1, '/addadmin 3'))
  assert.equal(bot.isAdmin('3'), true)
  await bot.handleMessage(msg(3, '/ban 44 spamming'))
  assert.ok(db.data.bans['44'])
  await bot.handleMessage(msg(44, '/start'))
  assert.match(sent.at(-1).params.text, /banned/i)
  await bot.handleMessage(msg(3, '/unban 44'))
  assert.equal(db.data.bans['44'], undefined)
  await bot.handleMessage(msg(1, '/deladmin 3'))
  assert.equal(bot.isAdmin('3'), false)
  await bot.handleMessage(msg(1, '/issue 55 lifetime'))
  assert.equal(Object.values(db.data.servers)[0].planId, 'lifetime')
  assert.equal(Object.values(db.data.servers)[0].expiresAt, null)
})

test('get ID sends largest profile photo', async () => {
  const { bot, sent } = harness()
  await bot.init()
  await bot.handleCallback({ id: 'c', from: { id: 30, first_name: 'Zed', username: 'zed' }, message: { chat: { id: 30 } }, data: 'lang:en' })
  await bot.handleCallback({ id: 'c', from: { id: 20, first_name: 'Buyer' }, message: { chat: { id: 20 } }, data: 'verifyjoin' })
  await bot.handleMessage(msg(30, '/id'))
  const photo = sent.find((s) => s.method === 'sendPhoto' && s.params.photo === 'big')
  assert.ok(photo)
  assert.match(photo.params.caption, /30/)
})

test('music sends both audio and video; chatbot toggle replies', async () => {
  const { bot, sent } = harness()
  await bot.init()
  await bot.handleCallback({ id: 'c', from: { id: 40, first_name: 'M' }, message: { chat: { id: 40 } }, data: 'lang:en' })
  await bot.handleCallback({ id: 'c', from: { id: 40, first_name: 'M' }, message: { chat: { id: 40 } }, data: 'verifyjoin' })
  await bot.handleMessage(msg(40, '/music shape of you'))
  assert.ok(sent.some((s) => s.method === 'sendAudio'))
  assert.ok(sent.some((s) => s.method === 'sendVideo'))
  await bot.handleMessage(msg(40, '/chatbot'))
  await bot.handleMessage(msg(40, 'hello there'))
  assert.match(sent.at(-1).params.text, /hello from bot/)
})

test('music parsing helpers and chatbot fallback', async () => {
  assert.equal(bestMediaLink({ result: { download: 'https://cdn.example.com/song.mp3', thumb: 'https://x/y.jpg' } }, 'audio'), 'https://cdn.example.com/song.mp3')
  assert.equal(sniffAudio(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)])), 'audio/mpeg')
  assert.match(fallbackAnswer('what is the price?'), /\$1\.50/)
  const r = await askChatbot('hello', { env: {}, fetchImpl: async () => { throw new Error('down') } })
  assert.equal(r.provider, 'fallback')
})

test('claim free server: caps, max 5, days remaining, expiry', async () => {
  const { CLAIM_OFFER_END, CLAIM_MAX, daysRemaining } = require('../src/lib/plans')
  assert.equal(CLAIM_MAX, 5)
  assert.ok(daysRemaining(CLAIM_OFFER_END, new Date('2026-12-30T12:00:00+03:00').getTime()) >= 31)
  const { bot, db, sent } = harness()
  await bot.init()
  await bot.handleCallback({ id: 'c', from: { id: 60, first_name: 'Claimer' }, message: { chat: { id: 60 } }, data: 'lang:en' })
  await bot.handleCallback({ id: 'c', from: { id: 60, first_name: 'Claimer' }, message: { chat: { id: 60 } }, data: 'claim' })
  assert.match(sent.at(-1).params.text, /0\/5 claimed/)
  assert.match(sent.at(-1).params.text, /days remaining/)
  await bot.handleMessage(msg(60, 'Free Box'))
  await bot.handleMessage(msg(60, 'claimpass123'))
  assert.match(sent.at(-1).params.text, /512MB RAM \/ 2048MB disk \/ 50% CPU/)
  assert.match(sent.at(-1).params.text, /Free pool left/)
  await bot.handleMessage(msg(60, 'big please'))
  assert.match(sent.at(-1).params.text, /3 whole numbers/)
  await bot.handleMessage(msg(60, '0 0 0'))
  assert.match(sent.at(-1).params.text, /no unlimited/)
  await bot.handleMessage(msg(60, '2048 10240 200'))
  assert.match(sent.at(-1).params.text, /Too big for a free claim/)
  assert.equal(Object.keys(db.data.servers).length, 0)
  await bot.handleMessage(msg(60, '512 2048 50'))
  const srv = Object.values(db.data.servers)[0]
  assert.equal(srv.planId, 'claim')
  assert.deepEqual(srv.resources, { memory: 512, disk: 2048, cpu: 50 })
  assert.equal(srv.expiresAt, new Date(CLAIM_OFFER_END).toISOString())
  assert.ok(sent.some((x) => /Free claim 1\/5/.test(x.params?.text || '') && /days remaining/.test(x.params.text)))
  await bot.handleMessage(msg(60, '/myservers'))
  assert.match(sent.at(-1).params.text, /days remaining/)
  // max reached
  db.data.users['60'].claimCount = 5
  await bot.handleMessage(msg(60, '/claim'))
  assert.match(sent.at(-1).params.text, /maximum reached/)
})

test('admin Users and All Users buttons/commands chunk long lists, guard missing fields', async () => {
  const { bot, db, sent } = harness()
  await bot.init()
  for (let i = 0; i < 200; i++) db.data.users[String(1000 + i)] = { id: String(1000 + i), firstName: 'User ' + i + ' ' + 'x'.repeat(30), username: 'u' + i, lang: 'en', joinedVerified: i % 2 === 0 }
  delete db.data.banned // legacy bug field must not be required
  db.data.bans = { 9999: { reason: 'spam' } }
  const cb = (data) => bot.handleCallback({ id: 'c', from: { id: 1, first_name: 'Owner' }, message: { chat: { id: 1 } }, data })
  let before = sent.length
  await cb('admin:users')
  let msgs = sent.slice(before).filter((x) => x.method === 'sendMessage')
  assert.ok(msgs.length > 1, 'users chunked')
  assert.ok(msgs.every((x) => x.params.text.length < 3500))
  assert.match(msgs[0].params.text, /Total ever accessed: <b>20[01]<\/b>/)
  assert.match(msgs[0].params.text, /Banned: 1/)
  before = sent.length
  await cb('admin:allusers')
  msgs = sent.slice(before).filter((x) => x.method === 'sendMessage')
  assert.ok(msgs.length > 1, 'allusers chunked')
  assert.ok(msgs.every((x) => x.params.text.length < 3500))
  assert.match(msgs[0].params.text, /All Users in panel \(200\)/)
  assert.ok(msgs.some((x) => /paneluser199/.test(x.params.text)))
  await bot.handleMessage(msg(1, '/users'))
  assert.match(sent.at(-1).params.text, /Part \d+\/\d+|Users/)
  await bot.handleMessage(msg(1, '/allusers'))
  assert.ok(sent.at(-1).params.text.length < 3500)
})

test('panel listUsers paginates application API', async () => {
  const { createPanel } = require('../src/lib/pterodactyl')
  const calls = []
  const panel = createPanel({ panelUrl: 'https://panel.example.com', panelApiKey: 'k' }, { fetchImpl: async (url) => {
    calls.push(url)
    const page = Number(new URL(url).searchParams.get('page'))
    return { ok: true, json: async () => ({ data: [{ attributes: { id: page, username: 'u' + page } }], meta: { pagination: { total_pages: 2 } } }) }
  } })
  const users = await panel.listUsers()
  assert.equal(users.length, 2)
  assert.match(calls[0], /\/users\?per_page=100&page=1&include=servers/)
})

test('claim pool: 2048MB total across users, pauses when full, partial pool limits RAM', async () => {
  const { CLAIM_LIMITS, CLAIM_POOL_MEMORY_MB } = require('../src/lib/plans')
  assert.deepEqual(CLAIM_LIMITS, { memory: 512, disk: 2048, cpu: 50 })
  assert.equal(CLAIM_POOL_MEMORY_MB, 2048)
  const { bot, db, sent } = harness()
  await bot.init()
  const seedClaim = (id, memory, status = 'active') => { db.data.servers['seed' + id] = { id: 'seed' + id, telegramId: String(900 + id), planId: 'claim', status, resources: { memory, disk: 2048, cpu: 50 } } }
  seedClaim(1, 512); seedClaim(2, 512); seedClaim(3, 512); seedClaim(4, 256)
  seedClaim(5, 512, 'suspended') // suspended does not count
  // 256MB left in pool
  await bot.handleCallback({ id: 'c', from: { id: 61, first_name: 'Pool' }, message: { chat: { id: 61 } }, data: 'lang:en' })
  await bot.handleCallback({ id: 'c', from: { id: 61, first_name: 'Pool' }, message: { chat: { id: 61 } }, data: 'claim' })
  assert.match(sent.at(-1).params.text, /Free pool left: 256MB/)
  await bot.handleMessage(msg(61, 'Pool Box'))
  await bot.handleMessage(msg(61, 'poolpass123'))
  await bot.handleMessage(msg(61, '512 2048 50'))
  assert.match(sent.at(-1).params.text, /Only <b>256MB RAM<\/b> left in the free pool/)
  await bot.handleMessage(msg(61, '256 2048 50'))
  assert.equal(Object.values(db.data.servers).filter((x) => x.telegramId === '61').length, 1)
  // pool now full -> next user paused at start
  await bot.handleCallback({ id: 'c', from: { id: 62, first_name: 'Late' }, message: { chat: { id: 62 } }, data: 'lang:en' })
  await bot.handleMessage(msg(62, '/claim'))
  assert.match(sent.at(-1).params.text, /Free claim paused/)
  assert.match(sent.at(-1).params.text, /pool .* is full/)
})

test('complaints: category flow, save, notify admins/owner with Resolve, confirm, list, resolve notifies user', async () => {
  const { bot, db, sent } = harness()
  await bot.init()
  db.data.admins.push('3')
  const cb = (id, data) => bot.handleCallback({ id: 'c', from: { id, first_name: 'User' + id, username: 'user' + id }, message: { chat: { id } }, data })
  await cb(70, 'lang:en')
  // main menu has complaint button
  assert.match(JSON.stringify(sent.at(-1).params.reply_markup), /Complaints \/ Report a Problem/)
  await bot.handleMessage(msg(70, '/complaint'))
  assert.match(sent.at(-1).params.text, /Choose a category/)
  const cats = JSON.stringify(sent.at(-1).params.reply_markup)
  for (const label of ["Can't create server", 'Panel login', 'Payment', 'Server offline', 'Other']) assert.ok(cats.includes(label), label)
  await cb(70, 'complaint:cat:create')
  assert.match(sent.at(-1).params.text, /Describe the problem/)
  await bot.handleMessage(msg(70, 'hi'))
  assert.match(sent.at(-1).params.text, /more detail/)
  await bot.handleMessage(msg(70, 'Claim button says create failed <b>oops</b>'))
  const c = Object.values(db.data.complaints)[0]
  assert.equal(c.id, 'cmp1')
  assert.equal(c.telegramId, '70')
  assert.equal(c.category, 'create')
  assert.equal(c.categoryLabel, "Can't create server")
  assert.equal(c.status, 'open')
  assert.ok(c.createdAt)
  assert.match(sent.at(-1).params.text, /Complaint received/)
  assert.match(sent.at(-1).params.text, /cmp1/)
  // owner (1) and admin (3) notified with details + Resolve button, HTML escaped
  for (const adminId of [1, 3]) {
    const note = sent.find((x) => String(x.params?.chat_id) === String(adminId) && /New complaint cmp1/.test(x.params?.text || ''))
    assert.ok(note, 'admin ' + adminId + ' notified')
    assert.match(note.params.text, /Can.t create server/)
    assert.match(note.params.text, /&lt;b&gt;oops/)
    assert.match(JSON.stringify(note.params.reply_markup), /resolvecomplaint:cmp1/)
  }
  // non-admin cannot list/resolve
  await bot.handleMessage(msg(70, '/complaints'))
  assert.match(sent.at(-1).params.text, /Admins only/)
  await cb(70, 'resolvecomplaint:cmp1')
  assert.equal(db.data.complaints.cmp1.status, 'open')
  // admin list (button + command), many complaints chunk
  for (let i = 0; i < 60; i++) db.data.complaints['cmpX' + i] = { id: 'cmpX' + i, telegramId: '88', firstName: 'Bulk', username: 'bulk', category: 'other', categoryLabel: 'Other', text: 'problem ' + 'x'.repeat(120), status: 'open', createdAt: new Date().toISOString() }
  let before = sent.length
  await cb(1, 'admin:complaints')
  let msgs = sent.slice(before).filter((x) => x.method === 'sendMessage')
  assert.ok(msgs.length > 1, 'complaints chunked')
  assert.ok(msgs.every((x) => x.params.text.length < 3500))
  assert.match(msgs[0].params.text, /Open complaints \(61\)/)
  await bot.handleMessage(msg(3, '/complaints'))
  assert.ok(sent.at(-1).params.text.length < 3500)
  // resolve via button notifies user; idempotent
  await cb(3, 'resolvecomplaint:cmp1')
  assert.equal(db.data.complaints.cmp1.status, 'resolved')
  assert.equal(db.data.complaints.cmp1.resolvedBy, '3')
  assert.ok(sent.some((x) => x.params?.chat_id === '70' && /complaint cmp1 has been resolved/.test(x.params?.text || '')))
  await bot.handleMessage(msg(1, '/resolve cmp1'))
  assert.match(sent.at(-1).params.text, /already resolved/)
})
