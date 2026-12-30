'use strict'

// Helpers for surviving Telegram long-poll network failures without spamming
// the console. Node's fetch reports almost every network problem as a bare
// "fetch failed"; the real reason (DNS, reset, timeout, TLS...) is buried in
// error.cause, so we dig it out and explain it in plain language.

function causeChain(error) {
  const chain = []
  let current = error
  const seen = new Set()
  while (current && !seen.has(current) && chain.length < 6) {
    seen.add(current)
    chain.push(current)
    current = current.cause
  }
  return chain
}

function errorCode(error) {
  for (const item of causeChain(error)) {
    if (item?.code) return String(item.code)
  }
  return ''
}

function describeError(error) {
  const parts = []
  for (const item of causeChain(error)) {
    const code = item?.code ? String(item.code) : ''
    const message = String(item?.message || item || '').trim()
    const label = code && !message.includes(code) ? `${code}: ${message}` : message
    if (label && !parts.includes(label)) parts.push(label)
  }
  return parts.join(' ← ') || 'unknown error'
}

const HINTS = {
  conflict: 'Another copy of this bot is polling with the same Telegram token (or a webhook is set). Stop the other copy — only ONE instance may use this token — then restart. This bot calls deleteWebhook on startup.',
  unauthorized: 'Telegram rejected the bot token (401). Check TELEGRAM_BOT_TOKEN in .env / startup settings against @BotFather, fix it, then restart.',
  rate: 'Telegram is rate-limiting this bot (429). Waiting the time Telegram asked for before polling again.',
  dns: 'DNS lookup failed — the host cannot resolve api.telegram.org. Check the server internet/DNS, or set TELEGRAM_API_BASE / TELEGRAM_PROXY_URL if your host blocks Telegram.',
  timeout: 'Connection to Telegram timed out — slow/blocked network or a panel/proxy killing long connections. Polling now uses a shorter 25s long-poll and keeps retrying with backoff.',
  reset: 'Telegram connection was reset — often a host firewall/proxy or flaky network. Retrying with backoff; if it never recovers, check host internet or set TELEGRAM_PROXY_URL.',
  tls: 'TLS/certificate problem talking to Telegram — check the server clock and CA certificates, or any intercepting proxy on the host.',
  network: 'Network error reaching Telegram — check the host has internet access and api.telegram.org is not blocked.',
  api: 'Telegram API returned an error (see description). Retrying with backoff.',
  unknown: 'Unexpected polling error. Retrying with backoff.'
}

function classifyTelegramError(error) {
  const status = Number(error?.status || error?.statusCode || 0)
  const description = String(error?.description || error?.message || '')
  const code = errorCode(error)
  const text = `${code} ${description} ${describeError(error)}`

  let kind = 'unknown'
  if (status === 409 || /409|terminated by other getUpdates|another.*polling|webhook is active/i.test(text)) kind = 'conflict'
  else if (status === 401 || /\b401\b|unauthorized|invalid token/i.test(text)) kind = 'unauthorized'
  else if (status === 429 || /\b429\b|too many requests/i.test(text)) kind = 'rate'
  else if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) kind = 'dns'
  else if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|AbortError|TimeoutError|timed? ?out/i.test(text)) kind = 'timeout'
  else if (/ECONNRESET|UND_ERR_SOCKET|socket hang up|ECONNABORTED|EPIPE/i.test(text)) kind = 'reset'
  else if (/CERT|TLS|SSL|UNABLE_TO_VERIFY|DEPTH_ZERO|SELF_SIGNED/i.test(text)) kind = 'tls'
  else if (/ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|fetch failed/i.test(text)) kind = 'network'
  else if (status >= 400) kind = 'api'

  return {
    kind,
    code,
    status: status || null,
    retryAfter: Number(error?.retryAfter || error?.parameters?.retry_after || 0) || null,
    detail: describeError(error),
    hint: HINTS[kind]
  }
}

// Exponential backoff with jitter, capped. retry_after from Telegram wins.
function pollBackoffMs(attempt, info = {}, random = Math.random) {
  if (info.retryAfter) return Math.min(300000, Math.max(1000, info.retryAfter * 1000 + 500))
  const n = Math.max(1, Number(attempt) || 1)
  let base = Math.min(60000, 2000 * 2 ** (n - 1))
  if (info.kind === 'conflict') base = Math.max(base, 15000)
  if (info.kind === 'unauthorized') base = Math.max(base, 60000)
  const jitter = base * 0.25 * (random() * 2 - 1)
  return Math.round(Math.max(1000, base + jitter))
}

// Logs the first failure in full, then only a summary once a minute while the
// same kind of failure continues, and one line when polling recovers.
function createPollErrorLogger({ log = console.error, now = Date.now, summaryEveryMs = 60000 } = {}) {
  let failures = 0
  let firstAt = 0
  let lastSummaryAt = 0
  let lastKind = ''

  return {
    failure(error, retryMs) {
      const info = classifyTelegramError(error)
      const at = now()
      failures += 1
      if (failures === 1 || info.kind !== lastKind) {
        firstAt = failures === 1 ? at : firstAt || at
        lastSummaryAt = at
        log(`[telegram] polling error (${info.kind}): ${info.detail}`)
        log(`[telegram] ${info.hint}`)
        log(`[telegram] WhatsApp sessions keep running; retrying Telegram polling in ${Math.round(retryMs / 1000)}s (attempt ${failures}). Further failures will be summarised once a minute, not spammed.`)
      } else if (at - lastSummaryAt >= summaryEveryMs) {
        lastSummaryAt = at
        const mins = Math.max(1, Math.round((at - firstAt) / 60000))
        log(`[telegram] polling still failing (${info.kind}: ${info.detail}) — attempt ${failures}, down ~${mins} min, next retry in ${Math.round(retryMs / 1000)}s. ${info.hint}`)
      }
      lastKind = info.kind
      return info
    },
    success() {
      if (!failures) return false
      const mins = Math.max(0, Math.round((now() - firstAt) / 60000))
      log(`[telegram] polling recovered after ${failures} failed attempt(s)${mins ? ` (~${mins} min)` : ''}.`)
      failures = 0
      firstAt = 0
      lastSummaryAt = 0
      lastKind = ''
      return true
    },
    get failures() { return failures }
  }
}

module.exports = { causeChain, errorCode, describeError, classifyTelegramError, pollBackoffMs, createPollErrorLogger, HINTS }
