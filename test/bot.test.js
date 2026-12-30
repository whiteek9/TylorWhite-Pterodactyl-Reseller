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
const { parseIds, mergeConfig, mask } = require('../src/lib/config')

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

test('claim free server: any size, max 5, days remaining, expiry', async () => {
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
  assert.match(sent.at(-1).params.text, /any size/)
  await bot.handleMessage(msg(60, 'big please'))
  assert.match(sent.at(-1).params.text, /3 whole numbers/)
  await bot.handleMessage(msg(60, '0 0 0'))
  const srv = Object.values(db.data.servers)[0]
  assert.equal(srv.planId, 'claim')
  assert.deepEqual(srv.resources, { memory: 0, disk: 0, cpu: 0 })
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
