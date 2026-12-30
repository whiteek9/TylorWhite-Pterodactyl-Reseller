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
    let data
    try { data = await api('GET', `/nests/${cfg.nestId || 1}/eggs/${cfg.eggId || 1}?include=variables`) }
    catch (e) {
      if (e.status !== 404) throw e
      // SPARTA-28 fork: eggs are direct, no nests route.
      try { data = await api('GET', `/eggs/${cfg.eggId || 15}?include=variables`) }
      catch { data = { attributes: { docker_image: 'ghcr.io/pterodactyl/yolks:nodejs_22', startup: 'export PORT=${SERVER_PORT}; npm start' } } }
    }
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
  async function ensureUser({ telegramId, firstName = '', username = '', customPassword = null }) {
    const email = `tg${telegramId}@tylorwhite.local`
    const existing = await findUserByEmail(email).catch(() => null)
    if (existing) return { user: existing, password: null, created: false }
    const password = customPassword || crypto.randomBytes(9).toString('base64url')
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
    const body = {
      name: String(name).slice(0, 60), user: userId, egg: Number(cfg.eggId || 1),
      docker_image: egg.dockerImage, startup: egg.startup, environment: egg.environment,
      limits: { memory: limits.memory, swap: 0, disk: limits.disk, io: 500, cpu: limits.cpu },
      feature_limits: { databases: 1, allocations: 1, backups: 1 },
      deploy: { locations: [Number(cfg.locationId || 1)], dedicated_ip: false, port_range: [] },
      start_on_completion: true, skip_scripts: false, oom_disabled: false
    }
    const data = await api('POST', '/servers', body)
    return data.attributes
  }
  async function listServers() {
    const out = []
    for (let page = 1; page <= 20; page++) {
      const data = await api('GET', `/servers?per_page=100&page=${page}&include=user,node,allocations`)
      out.push(...(data.data || []).map((x) => x.attributes))
      const pg = data?.meta?.pagination
      if (!pg || page >= (pg.total_pages || 1)) break
    }
    return out
  }
  async function listUsers() {
    const out = []
    for (let page = 1; page <= 20; page++) {
      const data = await api('GET', `/users?per_page=100&page=${page}&include=servers`)
      out.push(...(data.data || []).map((x) => x.attributes || x))
      const pg = data?.meta?.pagination
      if (!pg || page >= (pg.total_pages || 1)) break
    }
    return out
  }
  const suspend = (id) => api('POST', `/servers/${id}/suspend`)
  const unsuspend = (id) => api('POST', `/servers/${id}/unsuspend`)
  const deleteServer = (id) => api('DELETE', `/servers/${id}`)
  return { configured, validate, ensureUser, createServer, listServers, listUsers, suspend, unsuspend, deleteServer, base }
}
module.exports = { createPanel }
