import { useState, useMemo, useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { MergedResource } from '../types.js'

type FilterType = 'all' | 'application' | 'service' | 'docker-compose'
type FilterMonitored = 'all' | 'monitored' | 'unmonitored'

interface ResourcesResponse {
  resources: MergedResource[]
  error?: string
}

interface SyncResponse {
  created: number
  deleted: number
  skipped: number
  errors: string[]
}

export function App() {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<FilterType>('all')
  const [monitoredFilter, setMonitoredFilter] = useState<FilterMonitored>('all')
  const [selections, setSelections] = useState<Map<string, boolean>>(new Map())
  const [initialized, setInitialized] = useState(false)

  const { data, isLoading, error, isFetching } = useQuery<ResourcesResponse>({
    queryKey: ['resources'],
    queryFn: async () => {
      const res = await fetch('/api/resources')
      if (!res.ok) throw new Error(`Failed to fetch: ${res.status}`)
      return res.json()
    },
  })

  const syncMutation = useMutation<SyncResponse, Error, string[]>({
    mutationFn: async (monitorUrls) => {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monitorUrls }),
      })
      if (!res.ok) throw new Error(`Sync failed: ${res.status}`)
      return res.json()
    },
    onSuccess: () => {
      setInitialized(false)
      queryClient.invalidateQueries({ queryKey: ['resources'] })
    },
  })

  const resources = data?.resources ?? []

  // Initialize selections from server state on first load
  if (resources.length > 0 && !initialized) {
    const initial = new Map<string, boolean>()
    for (const r of resources) {
      initial.set(r.url, r.monitored)
    }
    setSelections(initial)
    setInitialized(true)
  }

  const isSelected = useCallback(
    (url: string) => selections.get(url) ?? false,
    [selections]
  )

  const toggle = useCallback((url: string) => {
    setSelections((prev) => {
      const next = new Map(prev)
      next.set(url, !next.get(url))
      return next
    })
  }, [])

  const filtered = useMemo(() => {
    return resources.filter((r) => {
      if (typeFilter !== 'all' && r.type !== typeFilter) return false
      if (monitoredFilter === 'monitored' && !isSelected(r.url)) return false
      if (monitoredFilter === 'unmonitored' && isSelected(r.url)) return false
      if (search) {
        const q = search.toLowerCase()
        return r.name.toLowerCase().includes(q) || r.url.toLowerCase().includes(q)
      }
      return true
    })
  }, [resources, typeFilter, monitoredFilter, search, isSelected])

  // Group by type
  const grouped = useMemo(() => {
    const groups: Record<string, MergedResource[]> = {}
    for (const r of filtered) {
      const key = r.type
      if (!groups[key]) groups[key] = []
      groups[key].push(r)
    }
    return groups
  }, [filtered])

  // Change summary
  const changes = useMemo(() => {
    let toAdd = 0
    let toRemove = 0
    let unchanged = 0
    for (const r of resources) {
      const selected = isSelected(r.url)
      if (selected && !r.monitored) toAdd++
      else if (!selected && r.monitored) toRemove++
      else unchanged++
    }
    return { toAdd, toRemove, unchanged, hasChanges: toAdd > 0 || toRemove > 0 }
  }, [resources, isSelected])

  const handleSync = () => {
    const urls = resources.filter((r) => isSelected(r.url)).map((r) => r.url)
    syncMutation.mutate(urls)
  }

  const toggleGroup = (type: string, checked: boolean) => {
    setSelections((prev) => {
      const next = new Map(prev)
      for (const r of resources) {
        if (r.type === type) next.set(r.url, checked)
      }
      return next
    })
  }

  const selectAll = () => {
    setSelections((prev) => {
      const next = new Map(prev)
      for (const r of filtered) next.set(r.url, true)
      return next
    })
  }

  const deselectAll = () => {
    setSelections((prev) => {
      const next = new Map(prev)
      for (const r of filtered) next.set(r.url, false)
      return next
    })
  }

  const typeLabels: Record<string, string> = {
    application: 'Applications',
    service: 'Services',
    'docker-compose': 'Docker Compose',
  }

  if (error) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-8">
        <div className="bg-red-950/50 border border-red-800 rounded-xl p-6 max-w-md">
          <h2 className="text-red-400 font-semibold text-lg mb-2">Connection Error</h2>
          <p className="text-red-300/80 text-sm">{(error as Error).message}</p>
          <p className="text-zinc-500 text-xs mt-3">Make sure the API server is running on port 3001.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Header */}
      <header className="border-b border-zinc-800 bg-zinc-950/80 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between">
          <div>
            <h1 className="text-lg font-semibold text-zinc-100 tracking-tight">Uptime Sync</h1>
            <p className="text-xs text-zinc-500 mt-0.5">Coolify &rarr; Uptime Kuma</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-zinc-600">
              {resources.length} resources
            </span>
            <button
              onClick={() => {
                setInitialized(false)
                queryClient.invalidateQueries({ queryKey: ['resources'] })
              }}
              disabled={isFetching}
              className="px-3 py-1.5 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg transition-colors disabled:opacity-50"
            >
              {isFetching ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>
      </header>

      {/* Filters */}
      <div className="max-w-5xl mx-auto px-6 py-3 flex flex-wrap items-center gap-3 border-b border-zinc-800/50">
        <input
          type="text"
          placeholder="Search by name or domain..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 min-w-[200px] bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-600 transition-colors"
        />
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as FilterType)}
          className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm text-zinc-300 focus:outline-none focus:border-zinc-600"
        >
          <option value="all">All types</option>
          <option value="application">Applications</option>
          <option value="service">Services</option>
          <option value="docker-compose">Docker Compose</option>
        </select>
        <select
          value={monitoredFilter}
          onChange={(e) => setMonitoredFilter(e.target.value as FilterMonitored)}
          className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm text-zinc-300 focus:outline-none focus:border-zinc-600"
        >
          <option value="all">All status</option>
          <option value="monitored">Monitored</option>
          <option value="unmonitored">Unmonitored</option>
        </select>
        <div className="flex gap-1.5">
          <button
            onClick={selectAll}
            className="px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 bg-zinc-900 border border-zinc-800 rounded-lg transition-colors"
          >
            Select all
          </button>
          <button
            onClick={deselectAll}
            className="px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 bg-zinc-900 border border-zinc-800 rounded-lg transition-colors"
          >
            Deselect all
          </button>
        </div>
      </div>

      {/* Content */}
      <main className="max-w-5xl mx-auto px-6 py-6 pb-24">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <div className="text-zinc-500 text-sm">Loading resources...</div>
          </div>
        ) : resources.length === 0 ? (
          <div className="flex items-center justify-center py-20">
            <div className="text-zinc-500 text-sm">No resources found. Check your Coolify connection.</div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex items-center justify-center py-20">
            <div className="text-zinc-500 text-sm">No resources match your filters.</div>
          </div>
        ) : (
          <div className="space-y-6">
            {(['application', 'service', 'docker-compose'] as const).map((type) => {
              const items = grouped[type]
              if (!items || items.length === 0) return null
              const allChecked = items.every((r) => isSelected(r.url))
              const someChecked = items.some((r) => isSelected(r.url))

              return (
                <section key={type}>
                  <div className="flex items-center justify-between mb-2">
                    <h2 className="text-xs font-semibold text-zinc-500 uppercase tracking-wider">
                      {typeLabels[type]} ({items.length})
                    </h2>
                    <button
                      onClick={() => toggleGroup(type, !allChecked)}
                      className="text-xs text-zinc-600 hover:text-zinc-400 transition-colors"
                    >
                      {allChecked ? 'Deselect group' : someChecked ? 'Select all' : 'Select group'}
                    </button>
                  </div>
                  <div className="bg-zinc-900/50 border border-zinc-800 rounded-xl overflow-hidden divide-y divide-zinc-800/50">
                    {items.map((r) => (
                      <ResourceRow
                        key={r.id}
                        resource={r}
                        selected={isSelected(r.url)}
                        onToggle={() => toggle(r.url)}
                      />
                    ))}
                  </div>
                </section>
              )
            })}
          </div>
        )}
      </main>

      {/* Sync Bar */}
      {initialized && (
        <div className="fixed bottom-0 left-0 right-0 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur-sm z-20">
          <div className="max-w-5xl mx-auto px-6 py-3 flex items-center justify-between">
            <div className="flex items-center gap-4 text-sm">
              {changes.toAdd > 0 && (
                <span className="text-emerald-400">
                  +{changes.toAdd} to add
                </span>
              )}
              {changes.toRemove > 0 && (
                <span className="text-red-400">
                  -{changes.toRemove} to remove
                </span>
              )}
              <span className="text-zinc-600">
                {changes.unchanged} unchanged
              </span>
            </div>
            <div className="flex items-center gap-3">
              {syncMutation.isSuccess && (
                <span className="text-xs text-emerald-400">
                  Synced: +{syncMutation.data.created} -{syncMutation.data.deleted}
                </span>
              )}
              {syncMutation.isError && (
                <span className="text-xs text-red-400">
                  {syncMutation.error.message}
                </span>
              )}
              <button
                onClick={handleSync}
                disabled={!changes.hasChanges || syncMutation.isPending}
                className="px-4 py-1.5 text-sm font-medium bg-indigo-600 hover:bg-indigo-500 disabled:bg-zinc-800 disabled:text-zinc-600 text-white rounded-lg transition-colors"
              >
                {syncMutation.isPending ? 'Syncing...' : 'Sync Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function ResourceRow({
  resource,
  selected,
  onToggle,
}: {
  resource: MergedResource
  selected: boolean
  onToggle: () => void
}) {
  const statusColor = resource.status.includes('running')
    ? resource.status.includes('healthy')
      ? 'bg-emerald-400'
      : 'bg-yellow-400'
    : 'bg-zinc-600'

  const hostname = (() => {
    try {
      const u = new URL(resource.url)
      return u.host
    } catch {
      return resource.url
    }
  })()

  return (
    <label className="flex items-center gap-4 px-4 py-3 hover:bg-zinc-800/30 cursor-pointer transition-colors">
      <input
        type="checkbox"
        checked={selected}
        onChange={onToggle}
        className="size-4 rounded border-zinc-600 bg-zinc-800 text-indigo-500 focus:ring-indigo-500/30 focus:ring-offset-0 accent-indigo-500"
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-zinc-200 truncate">{resource.name}</span>
          <span className={`inline-block size-1.5 rounded-full ${statusColor} shrink-0`} />
        </div>
        <div className="text-xs text-zinc-500 truncate mt-0.5">{hostname}</div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span className={`text-[10px] font-medium uppercase tracking-wider px-1.5 py-0.5 rounded ${
          resource.type === 'application'
            ? 'bg-blue-950/50 text-blue-400 border border-blue-900/50'
            : resource.type === 'service'
            ? 'bg-purple-950/50 text-purple-400 border border-purple-900/50'
            : 'bg-amber-950/50 text-amber-400 border border-amber-900/50'
        }`}>
          {resource.type === 'docker-compose' ? 'compose' : resource.type}
        </span>
        {resource.monitored && (
          <span className="text-[10px] font-medium text-emerald-500 bg-emerald-950/50 border border-emerald-900/50 px-1.5 py-0.5 rounded">
            monitored
          </span>
        )}
      </div>
    </label>
  )
}
