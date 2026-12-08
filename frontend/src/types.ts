export type SlotKind = 'programme' | 'ad'

export interface TimelineSlot {
  id: string
  start: number
  end: number
  kind: SlotKind
  source: 'auto' | 'manual'
  probability?: number
}

export interface DecisionTick {
  t: number
  is_ad: boolean
  probability: number
  confidence: number
  source: string
  latency_ms: number
  message: string
  /** Captured, waiting for Julia 2. Not a decision yet. */
  pending?: boolean
}

export interface ModelStatus {
  status: 'idle' | 'downloading' | 'installing' | 'ready' | 'error'
  progress: number
  downloaded_bytes: number
  total_bytes: number
  message: string
  error: string | null
  precision: string
  name?: ModelName
  label?: string
  repo?: string
}

export type ModelName = 'minus' | 'julia2'

export interface ScorePoint {
  t: number
  probability: number
  is_ad: boolean
  source?: string
  latency_ms?: number
}

export interface StreamInfo {
  id: string
  name: string
  url: string
  kind: 'live' | 'vod'
  note: string
  group?: string
  logo?: string
  flag?: string
}

export const BUFFER_SECONDS = 10
export const TICK_SECONDS = 1
export const AD_THRESHOLD = 0.7

export type Quality = 'low' | 'medium' | 'high' | 'auto'
