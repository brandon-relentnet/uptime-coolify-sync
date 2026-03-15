// --- Coolify types ---

export interface CoolifyApplication {
  id: number
  uuid: string
  name: string
  fqdn: string | null
  status: string
  description: string | null
  build_pack: string
  health_check_enabled: boolean
  health_check_path: string | null
  is_http_basic_auth_enabled: boolean
  http_basic_auth_username: string | null
  http_basic_auth_password: string | null
  docker_compose_domains: string | null
}

export interface CoolifyServiceApp {
  id: number
  uuid: string
  name: string
  human_name: string | null
  fqdn: string | null
  status: string
}

export interface CoolifyService {
  id: number
  uuid: string
  name: string
  fqdn: string | null
  status: string
  description: string | null
  applications: CoolifyServiceApp[]
}

/** Normalized resource extracted from Coolify (application, service, or compose sub-service) */
export interface CoolifyResource {
  id: number
  uuid: string
  name: string
  urls: string[]
  type: 'application' | 'service' | 'docker-compose'
  status: string
  description: string | null
  healthCheckPath: string | null
  basicAuth: {
    enabled: boolean
    username: string | null
    password: string | null
  }
}

// --- Uptime Kuma types ---

export interface UptimeKumaMonitor {
  id: number
  name: string
  url: string
  type: string
  active: boolean
  interval: number
  tags: UptimeKumaTag[]
  parent: number | null
}

export interface UptimeKumaTag {
  id: number
  tag_id: number
  monitor_id: number
  name: string
  color: string
  value: string
}

export interface AddMonitorParams {
  type: string
  name: string
  url: string
  interval: number
  retryInterval: number
  resendInterval: number
  maxretries: number
  timeout: number
  accepted_statuscodes: string[]
  ignoreTls: boolean
  maxredirects: number
  method: string
  active: boolean
  parent?: number
  authMethod?: string
  basic_auth_user?: string
  basic_auth_pass?: string
}

// --- Sync types ---

export interface SyncAction {
  action: 'create' | 'skip' | 'delete'
  resourceName: string
  url: string
  reason: string
  monitorId?: number
}

export interface SyncResult {
  created: number
  skipped: number
  deleted: number
  errors: number
  actions: SyncAction[]
}

// --- Config ---

export interface Config {
  coolify: {
    url: string
    apiKey: string
  }
  uptimeKuma: {
    url: string
    username: string
    password: string
  }
  dryRun: boolean
}

// --- API types (shared between server and frontend) ---

export interface MergedResource {
  id: string
  name: string
  url: string
  type: 'application' | 'service' | 'docker-compose'
  status: string
  monitored: boolean
  monitorId: number | null
  monitorActive: boolean | null
}

export interface SyncRequest {
  monitorUrls: string[]
}
