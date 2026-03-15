// --- Coolify types ---

export interface CoolifyApplication {
  id: number
  uuid: string
  name: string
  fqdn: string | null
  status: string
  description: string | null
  health_check_enabled: boolean
  health_check_path: string | null
  is_http_basic_auth_enabled: boolean
  http_basic_auth_username: string | null
  http_basic_auth_password: string | null
}

export interface CoolifyService {
  id: number
  uuid: string
  name: string
  fqdn: string | null
  status: string
  description: string | null
}

/** Normalized resource extracted from Coolify (application or service) */
export interface CoolifyResource {
  id: number
  uuid: string
  name: string
  urls: string[]
  type: 'application' | 'service'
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
