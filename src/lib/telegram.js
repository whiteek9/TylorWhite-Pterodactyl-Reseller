'use strict'
const { classifyTelegramError, describeError } = require('./telegram-polling')
try { require('node:dns').setDefaultResultOrder('ipv4first') } catch {}

function createTelegram(token, { apiBase = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org', fetchImpl = globalThis.fetch } = {}) {
  const base = `${String(apiBase).replace(/\/+$/, '')}/bot${token}`
  async function raw(url, init = {}, timeoutMs = 30000) {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      const info = classifyTelegramError(error)
      const err = new Error(`Telegram request failed (${info.kind}): ${describeError(error)}`, { cause: error })
      err.code = info.code; err.kind = info.kind
      throw err
    }
  }
  function apiError(method, body, status) {
    const err = new Error(`Telegram ${method} failed: ${body.description || status}`)
    err.status = Number(body.error_code || status) || status
    err.description = body.description || ''
    err.retryAfter = body.parameters?.retry_after
    err.kind = classifyTelegramError(err).kind
    return err
  }
  async function call(method, params = {}, timeoutMs = 30000) {
    const r = await raw(`${base}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) }, timeoutMs)
    const body = await r.json().catch(() => ({}))
    if (!body.ok) throw apiError(method, body, r.status)
    return body.result
  }
  async function callForm(method, fields = {}, files = {}) {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.append(k, typeof v === 'string' ? v : JSON.stringify(v))
    for (const [k, f] of Object.entries(files)) form.append(k, new Blob([f.buffer], { type: f.type || 'application/octet-stream' }), f.name)
    const r = await raw(`${base}/${method}`, { method: 'POST', body: form }, 120000)
    const body = await r.json().catch(() => ({}))
    if (!body.ok) throw apiError(method, body, r.status)
    return body.result
  }
  return { call, callForm }
}
function esc(s) { return String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) }
module.exports = { createTelegram, esc }
