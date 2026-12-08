import type { DecisionTick, ModelName, ModelStatus, StreamInfo } from '../types'

export async function fetchModels(): Promise<{ active: ModelName; models: ModelStatus[] }> {
  const res = await fetch('/api/models')
  if (!res.ok) throw new Error('Could not load models')
  return res.json()
}

export async function selectModel(name: ModelName): Promise<ModelStatus> {
  const res = await fetch(`/api/model/select?name=${name}`, { method: 'POST' })
  if (!res.ok) throw new Error('Could not switch model')
  return res.json()
}

export async function fetchStreams(): Promise<StreamInfo[]> {
  const res = await fetch('/api/streams')
  if (!res.ok) throw new Error('Could not load streams')
  const data = await res.json()
  return data.streams
}

export interface CatalogFacets {
  loading: boolean
  error: string | null
  total: number
  countries: { code: string; name: string; flag: string; count: number }[]
  categories: { name: string; count: number }[]
}

export async function fetchCatalogFacets(): Promise<CatalogFacets> {
  const res = await fetch('/api/iptv/facets')
  if (!res.ok) throw new Error('Could not load the channel catalogue')
  return res.json()
}

export async function searchCatalog(
  params: { q: string; country: string; category: string },
  signal?: AbortSignal,
): Promise<{ loading: boolean; total: number; results: StreamInfo[] }> {
  const qs = new URLSearchParams({ ...params, limit: '60' })
  const res = await fetch(`/api/iptv/search?${qs}`, { signal })
  if (!res.ok) throw new Error('Search failed')
  return res.json()
}

export async function startModel(force = false): Promise<ModelStatus> {
  const q = force ? '?force=true' : ''
  const res = await fetch(`/api/model/start${q}`, { method: 'POST' })
  return res.json()
}

export async function getModelStatus(): Promise<ModelStatus> {
  const res = await fetch('/api/model/status')
  return res.json()
}

export function subscribeModelProgress(onUpdate: (s: ModelStatus) => void): () => void {
  let stopped = false
  const tick = () => {
    if (stopped) return
    void getModelStatus()
      .then(onUpdate)
      .catch(() => undefined)
  }
  tick()
  const poll = window.setInterval(tick, 1000)
  return () => {
    stopped = true
    window.clearInterval(poll)
  }
}

export async function decideFrame(
  imageBase64: string,
  t: number,
  channel: string,
  threshold: number,
): Promise<DecisionTick> {
  const res = await fetch('/api/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_base64: imageBase64, t, channel, threshold }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(text || 'Decide failed')
  }
  return res.json()
}

export function formatBytes(n: number): string {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i += 1
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}
