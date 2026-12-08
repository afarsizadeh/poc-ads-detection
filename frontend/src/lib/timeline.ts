import type { DecisionTick, ScorePoint, SlotKind, TimelineSlot } from '../types'
import { TICK_SECONDS } from '../types'

export function uid(prefix = 's'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

/** Each finished score paints only its own 2s slice, never the gap after it. */
export function slotsFromTicks(ticks: DecisionTick[]): TimelineSlot[] {
  const sorted = ticks.filter((t) => !t.pending).sort((a, b) => a.t - b.t)
  if (!sorted.length) return []
  const out: TimelineSlot[] = []
  for (let i = 0; i < sorted.length; i++) {
    const tick = sorted[i]
    const start = tick.t
    const next = i + 1 < sorted.length ? sorted[i + 1].t : start + TICK_SECONDS
    const end = Math.min(next, start + TICK_SECONDS)
    if (end <= start) continue
    out.push({
      id: uid('auto'),
      start,
      end,
      kind: tick.is_ad ? 'ad' : 'programme',
      source: 'auto',
      probability: tick.probability,
    })
  }
  return out
}

/** Scores further apart than this are a real hole in the history, not a skipped frame. */
const MAX_GAP_SECONDS = 6

/**
 * Only a run of model scores at or above the threshold lasting at least
 * minSeconds counts as an ad; shorter spikes are treated as noise.
 */
export function confirmAds<T extends ScorePoint>(scores: T[], threshold: number, minSeconds = 3): T[] {
  const sorted = [...scores].sort((a, b) => a.t - b.t)
  const hot = sorted.map((s) => s.source !== 'heuristic' && s.probability >= threshold)
  const out = sorted.map((s) => ({ ...s, is_ad: false }))
  let i = 0
  while (i < sorted.length) {
    if (!hot[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < sorted.length && hot[j + 1] && sorted[j + 1].t - sorted[j].t <= MAX_GAP_SECONDS) j++
    const length = sorted[j].t - sorted[i].t + TICK_SECONDS
    if (length >= minSeconds - 0.05) for (let k = i; k <= j; k++) out[k].is_ad = true
    i = j + 1
  }
  return out
}

/** Continuous slots: each score covers up to the next one, so the bar has no holes. */
export function slotsFromScores(scores: ScorePoint[]): TimelineSlot[] {
  const out: TimelineSlot[] = []
  for (let i = 0; i < scores.length; i++) {
    const s = scores[i]
    const next = scores[i + 1]
    const end = next && next.t - s.t <= MAX_GAP_SECONDS ? next.t : s.t + TICK_SECONDS
    if (end <= s.t) continue
    out.push({
      id: `auto_${s.t.toFixed(2)}`,
      start: s.t,
      end,
      kind: s.is_ad ? 'ad' : 'programme',
      source: 'auto',
      probability: s.probability,
    })
  }
  return mergeOverlapping(out)
}

/** The confirmed score covering t, if any. */
export function scoreAt<T extends ScorePoint>(scores: T[], t: number): T | null {
  for (let i = scores.length - 1; i >= 0; i--) {
    const s = scores[i]
    if (s.t > t + 0.05) continue
    const next = scores[i + 1]
    const end = next && next.t - s.t <= MAX_GAP_SECONDS ? next.t : s.t + TICK_SECONDS
    return t < end ? s : null
  }
  return null
}

/**
 * Keep the decision covering the buffer picture, plus every 2s row the buffer
 * has not played past yet. A slow score must not wipe the rows still in the window.
 */
export function trimTicks(ticks: DecisionTick[], bufferTime: number): DecisionTick[] {
  const floor = bufferTime - TICK_SECONDS
  let covering = -Infinity
  for (const tick of ticks) {
    if (!tick.pending && tick.t <= bufferTime + 0.05 && tick.t > covering) covering = tick.t
  }
  return ticks.filter((tick) => {
    if (!tick.pending && tick.t === covering) return true
    return tick.t >= floor
  })
}

/**
 * The finished score whose 2s slice contains t.
 * A slow Julia must not keep the previous ad on screen after that slice ends.
 */
export function latestDecision(ticks: DecisionTick[], t: number): DecisionTick | null {
  let best: DecisionTick | null = null
  for (const tick of ticks) {
    if (tick.pending || tick.t > t + 0.05) continue
    if (!best || tick.t > best.t) best = tick
  }
  if (!best) return null
  if (t < best.t - 0.05 || t >= best.t + TICK_SECONDS) return null
  return best
}

export function activeKindAt(slots: TimelineSlot[], t: number): SlotKind {
  const covering = slots.filter((s) => t >= s.start && t < s.end)
  const manual = covering.find((s) => s.source === 'manual')
  if (manual) return manual.kind
  return covering[0]?.kind ?? 'programme'
}

export function splitSlot(
  slots: TimelineSlot[],
  id: string,
  at: number,
): TimelineSlot[] {
  const idx = slots.findIndex((s) => s.id === id)
  if (idx < 0) return slots
  const s = slots[idx]
  if (at <= s.start + 0.2 || at >= s.end - 0.2) return slots
  const left: TimelineSlot = { ...s, id: uid('m'), end: at, source: 'manual' }
  const right: TimelineSlot = {
    ...s,
    id: uid('m'),
    start: at,
    source: 'manual',
  }
  return [...slots.slice(0, idx), left, right, ...slots.slice(idx + 1)]
}

export function toggleSlotKind(slots: TimelineSlot[], id: string): TimelineSlot[] {
  return slots.map((s) =>
    s.id === id
      ? {
          ...s,
          kind: s.kind === 'ad' ? 'programme' : 'ad',
          source: 'manual',
        }
      : s,
  )
}

export function mergeOverlapping(slots: TimelineSlot[]): TimelineSlot[] {
  if (!slots.length) return []
  const sorted = [...slots].sort((a, b) => a.start - b.start)
  const out: TimelineSlot[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1]
    const cur = sorted[i]
    if (cur.kind === prev.kind && cur.start <= prev.end + 0.01) {
      prev.end = Math.max(prev.end, cur.end)
    } else {
      out.push({ ...cur })
    }
  }
  return out
}

export function formatTime(sec: number): string {
  const s = Math.max(0, sec)
  const m = Math.floor(s / 60)
  const r = s - m * 60
  return `${String(m).padStart(2, '0')}:${r.toFixed(1).padStart(4, '0')}`
}

export function formatLatency(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(1)} s`
}
