import type { CoolifyApplication, CoolifyResource, CoolifyService } from './types.js'

/**
 * Parse an FQDN string from Coolify into an array of URLs.
 * Coolify stores FQDNs as comma-separated values like "https://app.example.com,https://www.app.example.com"
 * Some FQDNs may lack a protocol — we default to https://.
 */
function parseFqdns(fqdn: string | null): string[] {
  if (!fqdn || fqdn.trim() === '') return []
  return fqdn
    .split(',')
    .map((url) => url.trim())
    .filter((url) => url.length > 0)
    .map((url) => {
      // If no protocol, default to https
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        return `https://${url}`
      }
      return url
    })
}

/**
 * Parse the docker_compose_domains JSON field into an array of URLs.
 * Format: {"backend":{"domain":"https://api.example.com"},"frontend":{"domain":"https://example.com"}}
 */
function parseComposeDomains(raw: string | null): Array<{ service: string; url: string }> {
  if (!raw || raw.trim() === '') return []
  try {
    const parsed = JSON.parse(raw) as Record<string, { domain?: string }>
    const results: Array<{ service: string; url: string }> = []
    for (const [service, config] of Object.entries(parsed)) {
      if (config?.domain) {
        const urls = parseFqdns(config.domain)
        for (const url of urls) {
          results.push({ service, url })
        }
      }
    }
    return results
  } catch {
    return []
  }
}

export class CoolifyClient {
  private baseUrl: string
  private apiKey: string

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.apiKey = apiKey
  }

  private async request<T>(endpoint: string): Promise<T> {
    const url = `${this.baseUrl}/api/v1${endpoint}`
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
      },
    })

    if (!response.ok) {
      const body = await response.text().catch(() => 'no body')
      throw new Error(`Coolify API ${endpoint} failed: ${response.status} ${response.statusText} - ${body}`)
    }

    return response.json() as Promise<T>
  }

  async fetchApplications(): Promise<CoolifyApplication[]> {
    return this.request<CoolifyApplication[]>('/applications')
  }

  async fetchServices(): Promise<CoolifyService[]> {
    return this.request<CoolifyService[]>('/services')
  }

  /**
   * Fetch all resources from Coolify and normalize them into a flat list
   * with extracted URLs and metadata. Covers three domain sources:
   *   1. Application top-level fqdn
   *   2. Service sub-application fqdns (service.applications[].fqdn)
   *   3. Docker-compose domains (application.docker_compose_domains)
   */
  async fetchAllResources(): Promise<CoolifyResource[]> {
    const [applications, services] = await Promise.all([
      this.fetchApplications(),
      this.fetchServices(),
    ])

    const resources: CoolifyResource[] = []

    for (const app of applications) {
      // Source 1: Top-level fqdn on applications
      const topLevelUrls = parseFqdns(app.fqdn)

      // Source 3: Docker-compose domains
      const composeDomains = parseComposeDomains(app.docker_compose_domains)

      if (topLevelUrls.length > 0) {
        resources.push({
          id: app.id,
          uuid: app.uuid,
          name: app.name || `app-${app.uuid.slice(0, 8)}`,
          urls: topLevelUrls,
          type: 'application',
          status: app.status,
          description: app.description,
          healthCheckPath: app.health_check_enabled ? app.health_check_path : null,
          basicAuth: {
            enabled: app.is_http_basic_auth_enabled ?? false,
            username: app.http_basic_auth_username ?? null,
            password: app.http_basic_auth_password ?? null,
          },
        })
      }

      // Add docker-compose sub-service domains as separate resources
      if (composeDomains.length > 0) {
        const appName = app.name || `app-${app.uuid.slice(0, 8)}`
        for (const { service, url } of composeDomains) {
          resources.push({
            id: app.id,
            uuid: `${app.uuid}-compose-${service}`,
            name: `${cleanAppName(appName)} (${service})`,
            urls: [url],
            type: 'docker-compose',
            status: app.status,
            description: app.description,
            healthCheckPath: null,
            basicAuth: {
              enabled: app.is_http_basic_auth_enabled ?? false,
              username: app.http_basic_auth_username ?? null,
              password: app.http_basic_auth_password ?? null,
            },
          })
        }
      }
    }

    // Source 2: Service sub-application fqdns
    for (const svc of services) {
      const subApps = svc.applications ?? []

      for (const subApp of subApps) {
        const subAppUrls = parseFqdns(subApp.fqdn)
        if (subAppUrls.length === 0) continue

        const displayName = subApp.human_name || subApp.name || svc.name
        const fullName = svc.name !== displayName
          ? `${svc.name} - ${displayName}`
          : displayName

        resources.push({
          id: subApp.id,
          uuid: subApp.uuid,
          name: fullName,
          urls: subAppUrls,
          type: 'service',
          status: subApp.status,
          description: svc.description,
          healthCheckPath: null,
          basicAuth: { enabled: false, username: null, password: null },
        })
      }
    }

    return resources
  }
}

/**
 * Clean up a Coolify app name for use as a compose sub-service parent.
 * Strips git-style refs from names like "brandon-relentnet/nationcam:main-lwog0gcg..."
 */
function cleanAppName(name: string): string {
  // If it has the "owner/project:branch-hash" pattern, extract just the project
  const match = name.match(/\/([^:]+)/)
  if (match) {
    return match[1]
      .split('-')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ')
  }
  // Strip trailing UUIDs like "-h8g8g0w4s4kcs0ko4c8gck8o"
  return name.replace(/-[a-z0-9]{20,}$/, '')
}
