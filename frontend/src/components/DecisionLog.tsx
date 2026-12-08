import type { DecisionTick } from '../types'
import { formatLatency, formatTime } from '../lib/timeline'

interface Props {
  ticks: DecisionTick[]
  bufferSeconds: number
}

export function DecisionLog({ ticks, bufferSeconds }: Props) {
  const recent = [...ticks].sort((a, b) => b.t - a.t).slice(0, 8)

  return (
    <aside className="log" aria-label="Decision buffer">
      <div className="log__head">
        <h2>{bufferSeconds}s buffer</h2>
      </div>
      <ul className="log__list">
        {recent.length === 0 && <li className="muted">Waiting for the first frame…</li>}
        {recent.map((t) => (
          <li key={t.t} className={t.pending ? 'is-pending' : t.is_ad ? 'is-ad' : ''}>
            <span className="mono">{formatTime(t.t)}</span>
            <span
              className={`badge ${t.pending ? 'badge--wait' : t.is_ad ? 'badge--ad' : 'badge--ok'}`}
            >
              {t.pending ? 'Scoring' : t.is_ad ? 'Ad' : 'Programme'}
            </span>
            <span className="mono">{t.pending ? '—' : `${(t.probability * 100).toFixed(0)}%`}</span>
            <span className="mono log__time" title={t.pending ? 'Still scoring' : 'Time the model took on this frame'}>
              {t.pending ? '…' : formatLatency(t.latency_ms)}
            </span>
          </li>
        ))}
      </ul>
    </aside>
  )
}
