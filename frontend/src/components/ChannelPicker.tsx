import { useEffect, useMemo } from 'react'
import type { StreamInfo } from '../types'

interface Props {
  streams: StreamInfo[]
  value: string
  onChange: (id: string) => void
}

export function ChannelPicker({ streams, value, onChange }: Props) {
  const groups = useMemo(() => {
    const out = new Map<string, StreamInfo[]>()
    for (const s of streams) {
      const key = s.group ?? 'Slotcast'
      out.set(key, [...(out.get(key) ?? []), s])
    }
    return [...out.entries()]
  }, [streams])

  const index = streams.findIndex((s) => s.id === value)
  const step = (by: number) => {
    if (!streams.length) return
    const next = (Math.max(index, 0) + by + streams.length) % streams.length
    onChange(streams[next].id)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) return
      if (e.key === 'PageDown' || e.key === ']') step(1)
      if (e.key === 'PageUp' || e.key === '[') step(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <div className="channel-picker" role="group" aria-label="Channel">
      <button
        type="button"
        className="channel-picker__step"
        onClick={() => step(-1)}
        aria-label="Previous channel"
        title="Previous channel ( [ )"
      >
        ‹
      </button>
      <label className="select channel-picker__select">
        <span className="sr-only">Channel</span>
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {groups.map(([group, items]) => (
            <optgroup key={group} label={group}>
              {items.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <span className="channel-picker__count mono" aria-live="polite">
        {index >= 0 ? index + 1 : '–'}/{streams.length}
      </span>
      <button
        type="button"
        className="channel-picker__step"
        onClick={() => step(1)}
        aria-label="Next channel"
        title="Next channel ( ] )"
      >
        ›
      </button>
    </div>
  )
}
