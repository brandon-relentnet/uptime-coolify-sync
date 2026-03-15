import type { CoolifyResource, AddMonitorParams, SyncAction, SyncResult, UptimeKumaMonitor } from './types.js'
import { CoolifyClient } from './coolify.js'
import { UptimeKumaClient } from './uptimeKuma.js'

const SYNC_TAG_NAME = 'coolify-sync'
const SYNC_TAG_COLOR = '#6C5CE7'
const GROUP_NAME = 'Coolify Services'

const MONITOR_DEFAULTS: Omit<AddMonitorParams, 'name' | 'url' | 'type'> = {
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
}

function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/$/, '').toLowerCase()
  } catch {
    return url.toLowerCase().replace(/\/$/, '')
  }
}

/**
 * Clean up a Coolify resource name into a human-readable monitor name.
 * Handles patterns like:
 *   "brandon-relentnet/cambridgebg:main-ocg8ggs4wg8wssgko04c0080" -> "cambridgebg"
 *   "brandon-relentnet/starkids:main-r4wkk80o8ogkoskggskwwook" -> "starkids"
 *   "enanimate/potato:main-r8gkk00o4wsk4gk4go044o8g" -> "potato"
 *   "CC Website" -> "CC Website" (already clean)
 */
function cleanResourceName(name: string, url: string): string {
  // If the name looks like a clean human name (no slashes, no colons with hashes), keep it
  if (!name.includes('/') && !name.match(/:[a-z]+-[a-z0-9]{20,}/)) {
    return name
  }

  // Extract project name from "owner/project:branch-uuid" pattern
  const match = name.match(/\/([^:]+)/)
  if (match) {
    // Convert kebab-case to Title Case
    const project = match[1]
    return project
      .split('-')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  }

  // Fallback: use the hostname from the URL
  try {
    const hostname = new URL(url).hostname
    // Remove common TLDs and format nicely
    return hostname.replace(/\.(com|dev|app|io|net|org)$/, '')
  } catch {
    return name
  }
}

/** Check if a monitor has the coolify-sync tag */
function hasSyncTag(monitor: UptimeKumaMonitor): boolean {
  if (!monitor.tags || !Array.isArray(monitor.tags)) return false
  return monitor.tags.some((t) => t.name === SYNC_TAG_NAME)
}

export async function runSync(
  coolify: CoolifyClient,
  kuma: UptimeKumaClient,
  dryRun: boolean
): Promise<SyncResult> {
  const result: SyncResult = {
    created: 0,
    skipped: 0,
    deleted: 0,
    errors: 0,
    actions: [],
  }

  // 1. Fetch all resources from Coolify
  console.log('\n--- Fetching resources from Coolify ---')
  const resources = await coolify.fetchAllResources()
  console.log(`  Found ${resources.length} resources`)

  // Filter to only resources with URLs
  const resourcesWithUrls = resources.filter((r) => r.urls.length > 0)
  const resourcesWithoutUrls = resources.filter((r) => r.urls.length === 0)

  if (resourcesWithoutUrls.length > 0) {
    console.log(`  Skipping ${resourcesWithoutUrls.length} resources without domains:`)
    for (const r of resourcesWithoutUrls) {
      console.log(`    - ${r.name} (${r.type}, status: ${r.status})`)
    }
  }

  console.log(`  ${resourcesWithUrls.length} resources have domains to monitor`)

  // Build a flat list of all URLs that should be monitored
  const desiredMonitors: Array<{
    resource: CoolifyResource
    url: string
    displayName: string
  }> = []

  // First pass: collect all entries with their base names
  const rawEntries: Array<{
    resource: CoolifyResource
    url: string
    baseName: string
  }> = []

  for (const resource of resourcesWithUrls) {
    for (const url of resource.urls) {
      rawEntries.push({
        resource,
        url,
        baseName: cleanResourceName(resource.name, url),
      })
    }
  }

  // Second pass: detect duplicate base names and disambiguate with hostname
  const nameCount = new Map<string, number>()
  for (const entry of rawEntries) {
    nameCount.set(entry.baseName, (nameCount.get(entry.baseName) ?? 0) + 1)
  }

  for (const entry of rawEntries) {
    const isDuplicate = (nameCount.get(entry.baseName) ?? 0) > 1
    const displayName = isDuplicate
      ? `${entry.baseName} (${new URL(entry.url).hostname})`
      : entry.baseName

    desiredMonitors.push({ resource: entry.resource, url: entry.url, displayName })
  }

  // 2. Connect to Uptime Kuma and get existing monitors
  console.log('\n--- Fetching existing monitors from Uptime Kuma ---')
  const existingMonitorsMap = await kuma.getMonitors()
  const existingMonitors = Object.values(existingMonitorsMap)
  console.log(`  Found ${existingMonitors.length} existing monitors`)

  // 3. Ensure the sync tag exists
  let syncTagId: number | null = null
  if (!dryRun) {
    syncTagId = await ensureSyncTag(kuma)
  }

  // 4. Ensure the group monitor exists
  let groupMonitorId: number | null = null
  const existingGroup = existingMonitors.find(
    (m) => m.type === 'group' && m.name === GROUP_NAME
  )

  if (existingGroup) {
    groupMonitorId = existingGroup.id
    console.log(`  Using existing group: "${GROUP_NAME}" (id: ${groupMonitorId})`)
  } else if (!dryRun) {
    try {
      groupMonitorId = await kuma.addGroupMonitor(GROUP_NAME)
      console.log(`  Created group: "${GROUP_NAME}" (id: ${groupMonitorId})`)
      if (syncTagId) {
        await kuma.addMonitorTag(syncTagId, groupMonitorId)
      }
    } catch (err) {
      console.warn(`  Warning: Could not create group monitor: ${(err as Error).message}`)
      console.warn('  Monitors will be created without a parent group.')
    }
  } else {
    console.log(`  [DRY RUN] Would create group: "${GROUP_NAME}"`)
  }

  // 5. Determine what to create and what already exists
  console.log('\n--- Syncing monitors ---')

  // Index existing monitors by normalized URL for matching
  const existingByUrl = new Map<string, UptimeKumaMonitor>()
  for (const monitor of existingMonitors) {
    if (monitor.url) {
      existingByUrl.set(normalizeUrl(monitor.url), monitor)
    }
  }

  // Track which sync-tagged monitors are accounted for (still in Coolify)
  const accountedMonitorIds = new Set<number>()
  if (groupMonitorId) accountedMonitorIds.add(groupMonitorId)

  for (const { resource, url, displayName } of desiredMonitors) {
    const normalizedUrl = normalizeUrl(url)
    const existing = existingByUrl.get(normalizedUrl)

    if (existing) {
      // Monitor already exists for this URL
      accountedMonitorIds.add(existing.id)
      result.skipped++
      result.actions.push({
        action: 'skip',
        resourceName: displayName,
        url,
        reason: `Monitor already exists (id: ${existing.id})`,
      })
      console.log(`  SKIP  ${displayName} -> ${url} (already monitored, id: ${existing.id})`)
      continue
    }

    // Need to create a monitor
    if (dryRun) {
      result.created++
      result.actions.push({
        action: 'create',
        resourceName: displayName,
        url,
        reason: 'New monitor (dry run)',
      })
      console.log(`  [DRY] CREATE  ${displayName} -> ${url}`)
      continue
    }

    try {
      const params: AddMonitorParams = {
        ...MONITOR_DEFAULTS,
        type: 'http',
        name: displayName,
        url,
      }

      // Add parent group if available
      if (groupMonitorId) {
        params.parent = groupMonitorId
      }

      // Configure basic auth if the resource has it enabled
      if (resource.basicAuth.enabled && resource.basicAuth.username) {
        params.authMethod = 'basic'
        params.basic_auth_user = resource.basicAuth.username
        params.basic_auth_pass = resource.basicAuth.password ?? ''
        console.log(`  (basic auth enabled for ${displayName})`)
      }

      const monitorId = await kuma.addMonitor(params)
      accountedMonitorIds.add(monitorId)

      // Tag the monitor
      if (syncTagId) {
        try {
          await kuma.addMonitorTag(syncTagId, monitorId)
        } catch {
          // Non-fatal: tag might fail but monitor was created
          console.warn(`  Warning: Could not tag monitor ${monitorId}`)
        }
      }

      result.created++
      result.actions.push({
        action: 'create',
        resourceName: displayName,
        url,
        reason: 'New monitor created',
        monitorId,
      })
      console.log(`  CREATE  ${displayName} -> ${url} (id: ${monitorId})`)
    } catch (err) {
      result.errors++
      console.error(`  ERROR  ${displayName} -> ${url}: ${(err as Error).message}`)
    }
  }

  // 6. Delete stale monitors (tagged coolify-sync but no longer in Coolify)
  console.log('\n--- Checking for stale monitors ---')
  const syncTaggedMonitors = existingMonitors.filter((m) => hasSyncTag(m))
  let staleCount = 0

  for (const monitor of syncTaggedMonitors) {
    if (accountedMonitorIds.has(monitor.id)) continue
    // Skip the group monitor itself
    if (monitor.type === 'group') continue

    staleCount++

    if (dryRun) {
      result.deleted++
      result.actions.push({
        action: 'delete',
        resourceName: monitor.name,
        url: monitor.url || 'n/a',
        reason: 'No longer in Coolify (dry run)',
        monitorId: monitor.id,
      })
      console.log(`  [DRY] DELETE  ${monitor.name} (id: ${monitor.id}) -> ${monitor.url}`)
      continue
    }

    try {
      await kuma.deleteMonitor(monitor.id)
      result.deleted++
      result.actions.push({
        action: 'delete',
        resourceName: monitor.name,
        url: monitor.url || 'n/a',
        reason: 'No longer in Coolify',
        monitorId: monitor.id,
      })
      console.log(`  DELETE  ${monitor.name} (id: ${monitor.id}) -> ${monitor.url}`)
    } catch (err) {
      result.errors++
      console.error(`  ERROR deleting ${monitor.name} (id: ${monitor.id}): ${(err as Error).message}`)
    }
  }

  if (staleCount === 0) {
    console.log('  No stale monitors found')
  }

  return result
}

async function ensureSyncTag(kuma: UptimeKumaClient): Promise<number> {
  try {
    const tags = await kuma.getTags()
    const existing = tags.find((t) => t.name === SYNC_TAG_NAME)
    if (existing) {
      console.log(`  Using existing tag: "${SYNC_TAG_NAME}" (id: ${existing.id})`)
      return existing.id
    }
  } catch {
    // getTags might not be available in all versions; continue
  }

  try {
    const tag = await kuma.addTag(SYNC_TAG_NAME, SYNC_TAG_COLOR)
    console.log(`  Created tag: "${SYNC_TAG_NAME}" (id: ${tag.id})`)
    return tag.id
  } catch (err) {
    console.warn(`  Warning: Could not create sync tag: ${(err as Error).message}`)
    return 0
  }
}
