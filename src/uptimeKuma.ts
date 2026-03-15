import { io, Socket } from 'socket.io-client'
import type { AddMonitorParams, UptimeKumaMonitor, UptimeKumaTag } from './types.js'

const CONNECT_TIMEOUT = 15_000
const EVENT_TIMEOUT = 30_000

export class UptimeKumaClient {
  private socket: Socket | null = null
  private url: string
  private username: string
  private password: string
  private monitorListData: Record<string, UptimeKumaMonitor> = {}

  constructor(url: string, username: string, password: string) {
    this.url = url.replace(/\/$/, '')
    this.username = username
    this.password = password
  }

  /** Connect to Uptime Kuma via Socket.IO and authenticate */
  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Connection to Uptime Kuma timed out after ${CONNECT_TIMEOUT}ms`))
      }, CONNECT_TIMEOUT)

      this.socket = io(this.url, {
        transports: ['websocket'],
        reconnection: false,
      })

      // Uptime Kuma pushes the monitor list via this event after login
      this.socket.on('monitorList', (data: Record<string, UptimeKumaMonitor>) => {
        this.monitorListData = data
      })

      this.socket.on('connect', async () => {
        clearTimeout(timer)
        try {
          await this.authenticate()
          // Give a moment for monitorList to arrive after auth
          await new Promise((r) => setTimeout(r, 2000))
          resolve()
        } catch (err) {
          reject(err)
        }
      })

      this.socket.on('connect_error', (err) => {
        clearTimeout(timer)
        reject(new Error(`Socket.IO connection error: ${err.message}`))
      })
    })
  }

  private async authenticate(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.socket) return reject(new Error('Socket not connected'))

      this.socket.emit(
        'login',
        {
          username: this.username,
          password: this.password,
          token: '',
        },
        (response: { ok: boolean; msg?: string; token?: string }) => {
          if (response.ok) {
            resolve()
          } else {
            reject(new Error(`Uptime Kuma auth failed: ${response.msg ?? 'unknown error'}`))
          }
        }
      )
    })
  }

  /** Disconnect from Uptime Kuma */
  disconnect(): void {
    if (this.socket) {
      this.socket.disconnect()
      this.socket = null
    }
  }

  private emit<T>(event: string, ...args: unknown[]): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!this.socket) return reject(new Error('Socket not connected'))

      const timer = setTimeout(() => {
        reject(new Error(`Event "${event}" timed out after ${EVENT_TIMEOUT}ms`))
      }, EVENT_TIMEOUT)

      this.socket.emit(event, ...args, (response: T) => {
        clearTimeout(timer)
        resolve(response)
      })
    })
  }

  /** Get all existing monitors from the event-pushed data */
  async getMonitors(): Promise<Record<string, UptimeKumaMonitor>> {
    // The monitorList event fires automatically after login.
    // If we already have data, return it directly.
    if (Object.keys(this.monitorListData).length > 0) {
      return this.monitorListData
    }

    // Fallback: try the callback-based approach for older versions
    try {
      const response = await this.emit<unknown>('getMonitorList')

      if (Array.isArray(response)) {
        const map: Record<string, UptimeKumaMonitor> = {}
        for (const m of response as UptimeKumaMonitor[]) {
          map[String(m.id)] = m
        }
        return map
      }

      if (typeof response === 'object' && response !== null) {
        return response as Record<string, UptimeKumaMonitor>
      }
    } catch {
      // getMonitorList callback may not be supported in this version
    }

    return this.monitorListData
  }

  /** Add a new monitor */
  async addMonitor(params: AddMonitorParams): Promise<number> {
    const response = await this.emit<{ ok: boolean; monitorID?: number; msg?: string }>(
      'add',
      params
    )

    if (!response.ok) {
      throw new Error(`Failed to add monitor "${params.name}": ${response.msg ?? 'unknown error'}`)
    }

    return response.monitorID!
  }

  /** Delete a monitor by ID */
  async deleteMonitor(id: number): Promise<void> {
    const response = await this.emit<{ ok: boolean; msg?: string }>(
      'deleteMonitor',
      id
    )

    if (!response.ok) {
      throw new Error(`Failed to delete monitor ${id}: ${response.msg ?? 'unknown error'}`)
    }
  }

  /** Add a group monitor (type "group") to organize monitors */
  async addGroupMonitor(name: string): Promise<number> {
    const response = await this.emit<{ ok: boolean; monitorID?: number; msg?: string }>(
      'add',
      {
        type: 'group',
        name,
        active: true,
        // Groups don't need URL/interval but the API may require defaults
        interval: 60,
        retryInterval: 60,
        resendInterval: 0,
        maxretries: 0,
        timeout: 48,
        accepted_statuscodes: ['200-299'],
      }
    )

    if (!response.ok) {
      throw new Error(`Failed to create group "${name}": ${response.msg ?? 'unknown error'}`)
    }

    return response.monitorID!
  }

  /** Get all tags */
  async getTags(): Promise<UptimeKumaTag[]> {
    return new Promise((resolve, reject) => {
      if (!this.socket) return reject(new Error('Socket not connected'))

      const timer = setTimeout(() => {
        reject(new Error('getTags timed out'))
      }, EVENT_TIMEOUT)

      this.socket.emit(
        'getTags',
        (response: { ok: boolean; tags?: UptimeKumaTag[]; msg?: string }) => {
          clearTimeout(timer)
          if (Array.isArray(response)) {
            resolve(response as unknown as UptimeKumaTag[])
          } else if (response?.ok !== false && response?.tags) {
            resolve(response.tags)
          } else {
            // Some versions return the array directly
            resolve(Array.isArray(response) ? response : [])
          }
        }
      )
    })
  }

  /** Create a tag */
  async addTag(name: string, color: string): Promise<{ id: number }> {
    const response = await this.emit<{ ok: boolean; tag?: { id: number }; msg?: string }>(
      'addTag',
      { name, color }
    )

    if (!response.ok || !response.tag) {
      throw new Error(`Failed to create tag "${name}": ${response.msg ?? 'unknown error'}`)
    }

    return response.tag
  }

  /** Associate a tag with a monitor */
  async addMonitorTag(tagId: number, monitorId: number, value: string = ''): Promise<void> {
    const response = await this.emit<{ ok: boolean; msg?: string }>(
      'addMonitorTag',
      tagId,
      monitorId,
      value
    )

    if (!response.ok) {
      throw new Error(`Failed to tag monitor ${monitorId}: ${response.msg ?? 'unknown error'}`)
    }
  }
}
