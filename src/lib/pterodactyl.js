'use strict'
const crypto = require('crypto')
const { planResources } = require('./plans')

function createPanel(cfg, { fetchImpl = globalThis.fetch } = {}) {
  const base = String(cfg.panelUrl || '').replace(/\/+$/, '')
  const key = String(cfg.panelApiKey || '')
  const configured = () => Boolean(base && key)
  async function api(method, path, body) {
    if (!configured()) throw new Error('Pterodactyl panel is not configured yet. Admin: use /setup.')
    const r = await fetchImpl(`${base}/api/application${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000)
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      const detail = data?.errors?.map((e) => e.detail || e.code).join('; ') || data?.message || `HTTP ${r.status}`
      const err = new Error(`Pterodactyl API: ${detail}`)
      err.status = r.status
      throw err
    }
    return data
  }
  async function validate() {
    const data = await api('GET', '/users?per_page=1')
    return { ok: true, users: data?.meta?.pagination?.total ?? null }
  }
  async function eggDefaults() {
    const data = await api('GET', `/nests/${cfg.nestId || 1}/eggs/${cfg.eggId || 1}?include=variables`)
    const egg = data.attributes || {}
    const environment = {}
    for (const v of egg.relationships?.variables?.data || []) {
      const a = v.attributes
      if (a?.env_variable) environment[a.env_variable] = a.default_value ?? ''
    }
    return {
      dockerImage: cfg.dockerImage || egg.docker_image || Object.values(egg.docker_images || {})[0] || '',
      startup: cfg.startup || egg.startup || '',
      environment
    }
  }
  async function findUserByEmail(email) {
    const data = await api('GET', `/users?filter[email]=${encodeURIComponent(email)}`)
    return data?.data?.[0]?.attributes || null
  }
  async function ensureUser({ telegramId, firstName = '', username = '' }) {
    const email = `tg${telegramId}@tylorwhite.local`
    const existing = await findUserByEmail(email).catch(() => null)
    if (existing) return { user: existing, password: null, created: false }
    const password = crypto.randomBytes(9).toString('base64url')
    const uname = (`tg${telegramId}`).slice(0, 30)
    const data = await api('POST', '/users', {
      email, username: uname, first_name: String(firstName || 'Customer').slice(0, 50) || 'Customer',
      last_name: String(username || 'Telegram').slice(0, 50) || 'Telegram', password, root_admin: false, language: 'en'
    })
    return { user: data.attributes, password, created: true }
  }
  async function createServer({ userId, name, planId, resources }) {
    const egg = await eggDefaults()
    const limits = resources || planResources(planId, cfg)
    const allocation = cfg.nodeId ? { node_id: Number(cfg.nodeId) } : null
    const body = {
      name: String(name).slice(0, 60), user: userId, egg: Number(cfg.eggId || 1),
      docker_image: egg.dockerImage, startup: egg.startup, environment: egg.environment,
      limits: { memory: limits.memory, swap: 0, disk: limits.disk, io: 500, cpu: limits.cpu },
      feature_limits: { databases: 1, allocations: 1, backups: 1 },
      deploy: allocation ? undefined : { locations: [Number(cfg.locationId || 1)], dedicated_ip: false, port_range: [] },
      allocation: allocation ? { default: 0 } : undefined,
      start_on_completion: true, skip_scripts: false, oom_disabled: false
    }
    if (allocation) { delete body.deploy; body.node_id = allocation.node_id }
    const data = await api('POST', '/servers', body)
    return data.attributes
  }
  const suspend = (id) => api('POST', `/servers/${id}/suspend`)
  const unsuspend = (id) => api('POST', `/servers/${id}/unsuspend`)
  const deleteServer = (id) => api('DELETE', `/servers/${id}`)
  return { configured, validate, ensureUser, createServer, suspend, unsuspend, deleteServer, base }
}
module.exports = { createPanel }
