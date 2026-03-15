import 'dotenv/config'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { CoolifyClient } from './coolify.js'
import { UptimeKumaClient } from './uptimeKuma.js'
import type { CoolifyResource, MergedResource, UptimeKumaMonitor } from './types.js'

const SYNC_TAG_NAME = 'coolify-sync'
const SYNC_TAG_COLOR = '#6C5CE7'
const GROUP_NAME = 'Coolify Services'

function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/, '').toLowerCase()
  } catch {
    return url.toLowerCase().replace(/\/$/, '')
  }
}

function cleanResourceName(name: string, url: string): string {
  if (!name.includes('/') && !name.match(/:[a-z]+-[a-z0-9]{20,}/)) {
    return name
  }
  const match = name.match(/\/([^:]+)/)
  if (match) {
    return match[1]
      .split('-')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ')
  }
  try {
    return new URL(url).hostname
  } catch {
    return name
  }
}

function getConfig() {
  const coolifyUrl = process.env.COOLIFY_URL
  const coolifyApiKey = process.env.COOLIFY_API_KEY
  const uptimeKumaUrl = process.env.UPTIME_KUMA_URL
  const uptimeKumaUsername = process.env.UPTIME_KUMA_USERNAME
  const uptimeKumaPassword = process.env.UPTIME_KUMA_PASSWORD

  if (!coolifyUrl || !coolifyApiKey || !uptimeKumaUrl || !uptimeKumaUsername || !uptimeKumaPassword) {
    throw new Error('Missing required env vars. Check .env file.')
  }

  return { coolifyUrl, coolifyApiKey, uptimeKumaUrl, uptimeKumaUsername, uptimeKumaPassword }
}

function buildMergedList(
  resources: CoolifyResource[],
  monitors: Record<string, UptimeKumaMonitor>
): MergedResource[] {
  const monitorsByUrl = new Map<string, UptimeKumaMonitor>()
  for (const m of Object.values(monitors)) {
    if (m.url && m.type !== 'group') {
      monitorsByUrl.set(normalizeUrl(m.url), m)
    }
  }

  const merged: MergedResource[] = []

  for (const resource of resources) {
    for (const url of resource.urls) {
      const normalized = normalizeUrl(url)
      const existingMonitor = monitorsByUrl.get(normalized)

      merged.push({
        id: `${resource.uuid}-${normalized}`,
        name: cleanResourceName(resource.name, url),
        url,
        type: resource.type,
        status: resource.status,
        monitored: !!existingMonitor,
        monitorId: existingMonitor?.id ?? null,
        monitorActive: existingMonitor?.active ?? null,
      })
    }
  }

  // Deduplicate names
  const nameCount = new Map<string, number>()
  for (const r of merged) {
    nameCount.set(r.name, (nameCount.get(r.name) ?? 0) + 1)
  }
  for (const r of merged) {
    if ((nameCount.get(r.name) ?? 0) > 1) {
      try {
        r.name = `${r.name} (${new URL(r.url).hostname})`
      } catch { /* keep as-is */ }
    }
  }

  return merged
}

const app = new Hono()
app.use('*', cors())

app.get('/api/resources', async (c) => {
  try {
    const cfg = getConfig()
    const coolify = new CoolifyClient(cfg.coolifyUrl, cfg.coolifyApiKey)
    const kuma = new UptimeKumaClient(cfg.uptimeKumaUrl, cfg.uptimeKumaUsername, cfg.uptimeKumaPassword)

    const resources = await coolify.fetchAllResources()

    await kuma.connect()
    const monitors = await kuma.getMonitors()
    kuma.disconnect()

    const merged = buildMergedList(resources, monitors)

    return c.json({ resources: merged })
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500)
  }
})

app.post('/api/sync', async (c) => {
  try {
    const cfg = getConfig()
    const body = await c.req.json<{ monitorUrls: string[] }>()
    const desiredUrls = new Set(body.monitorUrls.map(normalizeUrl))

    const coolify = new CoolifyClient(cfg.coolifyUrl, cfg.coolifyApiKey)
    const kuma = new UptimeKumaClient(cfg.uptimeKumaUrl, cfg.uptimeKumaUsername, cfg.uptimeKumaPassword)

    const resources = await coolify.fetchAllResources()

    await kuma.connect()
    const monitors = await kuma.getMonitors()

    // Ensure tag
    let syncTagId = 0
    try {
      const tags = await kuma.getTags()
      const existing = tags.find((t) => t.name === SYNC_TAG_NAME)
      if (existing) {
        syncTagId = existing.id
      } else {
        const tag = await kuma.addTag(SYNC_TAG_NAME, SYNC_TAG_COLOR)
        syncTagId = tag.id
      }
    } catch { /* non-fatal */ }

    // Ensure group
    let groupId: number | null = null
    for (const m of Object.values(monitors)) {
      if (m.type === 'group' && m.name === GROUP_NAME) {
        groupId = m.id
        break
      }
    }
    if (!groupId) {
      try {
        groupId = await kuma.addGroupMonitor(GROUP_NAME)
        if (syncTagId) await kuma.addMonitorTag(syncTagId, groupId)
      } catch { /* non-fatal */ }
    }

    // Index monitors by URL
    const monitorsByUrl = new Map<string, UptimeKumaMonitor>()
    for (const m of Object.values(monitors)) {
      if (m.url && m.type !== 'group') {
        monitorsByUrl.set(normalizeUrl(m.url), m)
      }
    }

    let created = 0
    let deleted = 0
    let skipped = 0
    const errors: string[] = []

    // Create monitors for checked URLs that don't have one yet
    for (const resource of resources) {
      for (const url of resource.urls) {
        const normalized = normalizeUrl(url)
        if (!desiredUrls.has(normalized)) continue

        const existing = monitorsByUrl.get(normalized)
        if (existing) {
          skipped++
          continue
        }

        try {
          const displayName = cleanResourceName(resource.name, url)
          const monitorId = await kuma.addMonitor({
            type: 'http',
            name: displayName,
            url,
            interval: 60,
            retryInterval: 60,
            resendInterval: 0,
            maxretries: 3,
            timeout: 30,
            accepted_statuscodes: ['200-299'],
            ignoreTls: false,
            maxredirects: 10,
            method: 'GET',
            active: true,
            ...(groupId ? { parent: groupId } : {}),
            ...(resource.basicAuth.enabled && resource.basicAuth.username
              ? {
                  authMethod: 'basic',
                  basic_auth_user: resource.basicAuth.username,
                  basic_auth_pass: resource.basicAuth.password ?? '',
                }
              : {}),
          })

          if (syncTagId) {
            try { await kuma.addMonitorTag(syncTagId, monitorId) } catch { /* non-fatal */ }
          }
          created++
        } catch (err) {
          errors.push(`Create ${url}: ${(err as Error).message}`)
        }
      }
    }

    // Delete monitors for unchecked URLs (only coolify-sync tagged ones)
    for (const m of Object.values(monitors)) {
      if (m.type === 'group' || !m.url) continue
      const hasSyncTag = m.tags?.some((t) => t.name === SYNC_TAG_NAME) ?? false
      if (!hasSyncTag) continue

      const normalized = normalizeUrl(m.url)
      if (!desiredUrls.has(normalized)) {
        try {
          await kuma.deleteMonitor(m.id)
          deleted++
        } catch (err) {
          errors.push(`Delete ${m.name}: ${(err as Error).message}`)
        }
      }
    }

    kuma.disconnect()

    return c.json({ created, deleted, skipped, errors })
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500)
  }
})

app.get('/api/health', (c) => {
  try {
    getConfig()
    return c.json({ ok: true })
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, 500)
  }
})

const port = 3001
console.log(`API server running on http://localhost:${port}`)
serve({ fetch: app.fetch, port })
