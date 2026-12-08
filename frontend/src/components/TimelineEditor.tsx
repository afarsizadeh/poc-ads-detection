import { useMemo, useRef } from 'react'
import type { ScorePoint, TimelineSlot } from '../types'
import { TICK_SECONDS } from '../types'
import { formatLatency, formatTime } from '../lib/timeline'

interface Props {
  slots: TimelineSlot[]
  threshold: number
  scores: ScorePoint[]
  juliaMs: number | null
  modelLabel: string
  playhead: number
  duration: number
  onSeek: (t: number) => void
  onToggle: (id: string) => void
  onSplit: (id: string, at: number) => void
  onAddRange: (kind: 'programme' | 'ad', start: number, end: number) => void
}

export function TimelineEditor({
  slots,
  threshold,
  scores,
  juliaMs,
  modelLabel,
  playhead,
  duration,
  onSeek,
  onToggle,
  onSplit,
  onAddRange,
}: Props) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const latestScore = scores.length ? scores[scores.length - 1].t : 0
  const windowEnd = Math.max(playhead, latestScore, duration > 0 ? Math.min(duration, playhead + 16) : 0) + 8
  const origin = Math.max(0, windowEnd - 120)
  const span = Math.max(30, windowEnd - origin)

  const marks = useMemo(() => {
    const step = span > 90 ? 20 : span > 40 ? 10 : 5
    const out: number[] = []
    const first = Math.ceil(origin / step) * step
    for (let t = first; t <= origin + span + 0.01; t += step) out.push(t)
    return out
  }, [origin, span])

  const pct = (t: number) => `${((t - origin) / span) * 100}%`
  const slice = (start: number, end: number) => {
    const a = Math.max(start, origin)
    const b = Math.min(end, origin + span)
    return { left: pct(a), width: `${((b - a) / span) * 100}%` }
  }

  const pointerTime = (clientX: number) => {
    const el = trackRef.current
    if (!el) return 0
    const r = el.getBoundingClientRect()
    const x = Math.min(Math.max(clientX - r.left, 0), r.width)
    return origin + (x / r.width) * span
  }

  return (
    <section className="timeline" id="editor" aria-label="Slot editor">
      <div className="timeline__head">
        <div className="timeline__legend">
          <h2>Slots</h2>
          <span>
            <i className="swatch swatch--prog" /> Programme
          </span>
          <span>
            <i className="swatch swatch--ad" /> Ad
          </span>
          <span className="mono">Playhead {formatTime(playhead)}</span>
          <span
            className={`badge ${juliaMs == null ? 'badge--wait' : 'badge--ok'}`}
            title={`How long ${modelLabel} took on the last frame`}
          >
            {juliaMs == null ? `${modelLabel} —` : `${modelLabel} ${formatLatency(juliaMs)}`}
          </span>
        </div>
        <div className="timeline__actions">
          <button
            type="button"
            className="btn btn--tonal"
            onClick={() => onAddRange('programme', playhead, playhead + 4)}
          >
            Mark programme
          </button>
          <button
            type="button"
            className="btn btn--solid"
            onClick={() => onAddRange('ad', playhead, playhead + 4)}
          >
            Mark ad slot
          </button>
        </div>
      </div>

      <div
        className="timeline__ruler"
        ref={trackRef}
        onClick={(e) => onSeek(pointerTime(e.clientX))}
        role="slider"
        aria-valuemin={Math.round(origin)}
        aria-valuemax={Math.round(origin + span)}
        aria-valuenow={playhead}
        aria-label="Seek timeline"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') onSeek(playhead + 1)
          if (e.key === 'ArrowLeft') onSeek(Math.max(0, playhead - 1))
        }}
      >
        <div className="timeline__marks">
          {marks.map((t) => (
            <span key={t} style={{ left: pct(t) }}>
              {formatTime(t)}
            </span>
          ))}
        </div>

        <div className="timeline__scores" aria-label="Julia score along the seek bar">
          {scores.length === 0 && <span className="timeline__scores-empty">The score line lands here</span>}
          <svg className="score-svg" viewBox={`0 0 ${span} 1`} preserveAspectRatio="none" aria-hidden>
            <line
              x1={0}
              x2={span}
              y1={(1 - threshold) * 0.84 + 0.08}
              y2={(1 - threshold) * 0.84 + 0.08}
              className="score-line score-threshold"
            />
            {scores.map((score, index) => {
              const next = scores[index + 1]
              if (!next || next.t - score.t > TICK_SECONDS * 6) return null
              if (next.t < origin || score.t > origin + span) return null
              const y = (p: number) => (1 - p) * 0.84 + 0.08
              return (
                <line
                  key={`${score.t}-seg`}
                  x1={score.t - origin}
                  y1={y(score.probability)}
                  x2={next.t - origin}
                  y2={y(next.probability)}
                  className={score.is_ad ? 'score-line score-line--ad' : 'score-line'}
                />
              )
            })}
          </svg>
          {scores.map((score, index) => {
            if (score.t < origin || score.t > origin + span) return null
            const label = `${formatTime(score.t)} · ${(score.probability * 100).toFixed(0)}%${
              score.latency_ms != null ? ` · ${formatLatency(score.latency_ms)}` : ''
            }`
            return (
              <span
                key={`${score.t}-dot-${index}`}
                className={score.is_ad ? 'score-dot score-dot--ad' : 'score-dot'}
                style={{
                  left: pct(score.t),
                  top: `${(1 - score.probability) * 84 + 8}%`,
                }}
                title={label}
              />
            )
          })}
        </div>

        <div className="timeline__track">
          {slots.map((s) => {
            if (s.end <= origin || s.start >= origin + span) return null
            const box = slice(s.start, s.end)
            return (
            <button
              key={s.id}
              type="button"
              className={`clip clip--${s.kind} ${s.source === 'auto' ? 'clip--auto' : ''}`}
              style={box}
              title={`${s.kind} ${formatTime(s.start)}–${formatTime(s.end)}`}
              onClick={(e) => {
                e.stopPropagation()
                onToggle(s.id)
              }}
              onDoubleClick={(e) => {
                e.stopPropagation()
                onSplit(s.id, playhead)
              }}
            >
              <span className="clip__label">
                {s.kind === 'ad' ? 'Ad' : 'Prog'}
                {s.probability != null ? ` · ${(s.probability * 100).toFixed(0)}%` : ''}
              </span>
            </button>
            )
          })}
        </div>
        <div className="playhead" style={{ left: pct(playhead) }}>
          <span />
        </div>
      </div>

    </section>
  )
}
