'use strict'
const path = require('path')
const { ensureConfig, DATA_DIR } = require('./lib/config')
const { createDb } = require('./lib/db')
const { createTelegram } = require('./lib/telegram')
const { createPanel } = require('./lib/pterodactyl')
const { createBot } = require('./bot')
const { pollBackoffMs, createPollErrorLogger } = require('./lib/telegram-polling')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const cfg = await ensureConfig()
  const db = createDb(path.join(DATA_DIR, 'db.json'))
  if (!db.data.admins.length && cfg.adminIds?.length) db.data.admins = cfg.adminIds.filter((id) => String(id) !== String(cfg.ownerId))
  const tg = createTelegram(cfg.telegramToken)
  const panel = createPanel(cfg)
  const bot = createBot({ tg, db, cfg, panel })
  const started = Date.now()
  let me
  try {
    me = await bot.init()
  } catch (error) {
    console.error(`[telegram] sign-in failed: ${error.message}`)
    console.error('[telegram] Check the bot token from @BotFather, then restart. If the token changed, delete data/config.json or set TELEGRAM_BOT_TOKEN.')
    process.exit(1)
  }
  console.log(`[telegram] signed in as @${me.username} in ${Date.now() - started}ms — ${BOT_LABEL} polling for updates`)
  if (panel.configured()) {
    try { await panel.validate(); console.log(`[panel] connected to ${cfg.panelUrl}`) }
    catch (e) { console.error(`[panel] validation failed: ${e.message} — buyers cannot be provisioned until fixed (/setup).`) }
  } else {
    console.log('[panel] not configured yet — owner can run /setup in Telegram.')
  }
  bot.checkExpiry().catch(() => {})
  setInterval(() => bot.checkExpiry().catch(() => {}), 6 * 60 * 60 * 1000).unref()

  let offset = 0
  let attempt = 0
  const logger = createPollErrorLogger()
  process.on('SIGINT', () => { db.save(); process.exit(0) })
  process.on('SIGTERM', () => { db.save(); process.exit(0) })
  while (true) {
    try {
      const updates = await tg.call('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 40000)
      attempt = 0
      logger.success()
      for (const update of updates) {
        offset = update.update_id + 1
        try {
          if (update.callback_query) await bot.handleCallback(update.callback_query)
          else if (update.message) await bot.handleMessage(update.message)
        } catch (e) { console.error('[bot] update error:', e.message) }
      }
    } catch (error) {
      attempt += 1
      const { classifyTelegramError } = require('./lib/telegram-polling')
      const retryMs = pollBackoffMs(attempt, classifyTelegramError(error))
      logger.failure(error, retryMs)
      await sleep(retryMs)
    }
  }
}
const BOT_LABEL = 'TylorWhite Pterodactyl reseller'
main().catch((e) => { console.error('[fatal]', e.message); process.exit(1) })
