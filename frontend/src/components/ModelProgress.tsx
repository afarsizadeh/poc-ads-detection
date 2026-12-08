import type { ModelStatus } from '../types'
import { formatBytes } from '../lib/api'

interface Props {
  status: ModelStatus | null
  threshold: number
  onRetry: () => void
}

export function ModelProgress({ status, threshold, onRetry }: Props) {
  if (!status) {
    return (
      <div className="model-card" data-enter>
        <h2>Model</h2>
        <p className="lead">Checking weights</p>
      </div>
    )
  }

  const pct = Math.round((status.progress || 0) * 100)
  const ready = status.status === 'ready'
  const err = status.status === 'error'
  const label = status.label ?? 'Julia 2'

  return (
    <div className={`model-card ${ready ? 'is-ready' : ''} ${err ? 'is-error' : ''}`} data-enter>
      <div className="model-card__head">
        <h2>
          {label} · {status.precision}
        </h2>
        <span className={`pill pill--${status.status}`}>{status.status}</span>
      </div>
      <p className="lead">{status.message}</p>
      {!ready && !err && (
        <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="progress__bar" style={{ width: `${pct}%` }} />
        </div>
      )}
      <div className="model-meta">
        <span>{pct}%</span>
        {status.total_bytes > 0 && (
          <span>
            {formatBytes(status.downloaded_bytes)} / {formatBytes(status.total_bytes)}
          </span>
        )}
        <span>{status.repo ?? 'SupersonicLabs/Julia-2'}</span>
      </div>
      {err && (
        <div className="model-error">
          <p>{status.error || 'Download failed'}</p>
          <button type="button" className="btn btn--solid" onClick={onRetry}>
            Retry download
          </button>
        </div>
      )}
      {ready && <p className="hint">Scoring every second. Ad at {Math.round(threshold * 100)}% or above.</p>}
    </div>
  )
}
