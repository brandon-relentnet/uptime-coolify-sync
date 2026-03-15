import type { CoolifyApplication, CoolifyResource, CoolifyService } from './types.js'

/**
 * Parse an FQDN string from Coolify into an array of URLs.
 * Coolify stores FQDNs as comma-separated values like "https://app.example.com,https://www.app.example.com"
 */
function parseFqdns(fqdn: string | null): string[] {
  if (!fqdn || fqdn.trim() === '') return []
  return fqdn
    .split(',')
    .map((url) => url.trim())
    .filter((url) => url.length > 0)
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
   * with extracted URLs and metadata.
   */
  async fetchAllResources(): Promise<CoolifyResource[]> {
    const [applications, services] = await Promise.all([
      this.fetchApplications(),
      this.fetchServices(),
    ])

    const resources: CoolifyResource[] = []

    for (const app of applications) {
      resources.push({
        id: app.id,
        uuid: app.uuid,
        name: app.name || `app-${app.uuid.slice(0, 8)}`,
        urls: parseFqdns(app.fqdn),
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

    for (const svc of services) {
      resources.push({
        id: svc.id,
        uuid: svc.uuid,
        name: svc.name || `service-${svc.uuid.slice(0, 8)}`,
        urls: parseFqdns(svc.fqdn),
        type: 'service',
        status: svc.status,
        description: svc.description,
        healthCheckPath: null,
        basicAuth: { enabled: false, username: null, password: null },
      })
    }

    return resources
  }
}
