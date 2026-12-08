import type { ScorePoint } from '../types'
import { TICK_SECONDS } from '../types'
import { formatLatency, formatTime } from '../lib/timeline'

interface Props {
  scores: ScorePoint[]
  playhead: number
  title: string
  threshold: number
}

const WINDOW = 120
const WIDTH = 300
const HEIGHT = 48

export function ScoreChart({ scores, playhead, title, threshold }: Props) {
  const latest = scores[scores.length - 1]
  const end = latest ? latest.t : 0
  const start = end - WINDOW
  const visible = scores.filter((score) => score.t >= start - 0.01 && score.t <= end + 0.01)
  const juliaTimes = scores.filter((score) => score.source !== 'heuristic' && score.latency_ms != null)
  const average =
    juliaTimes.length > 0
      ? juliaTimes.reduce((sum, score) => sum + (score.latency_ms ?? 0), 0) / juliaTimes.length
      : null
  const y = (probability: number) => (1 - probability) * (HEIGHT - 8) + 4
  const x = (t: number) => ((t - start) / WINDOW) * WIDTH
  const thresholdY = y(threshold)
  const playX = x(playhead)
  const showPlay = playhead >= start && playhead <= end + 2

  return (
    <section className="chart" aria-label={`${title} scores every second`}>
      <div className="chart__head">
        <h2>{title}</h2>
        <span className="chart__stats">
          <span className="mono" title={`Average time ${title} took on these frames`}>
            {average == null ? 'avg —' : `avg ${formatLatency(average)}`}
          </span>
          <span className="mono">{latest ? `${(latest.probability * 100).toFixed(0)}%` : '—'}</span>
        </span>
      </div>
      {visible.length === 0 ? (
        <p className="muted">A point every second, once the model answers.</p>
      ) : (
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Ad probability">
          <line x1={0} x2={WIDTH} y1={thresholdY} y2={thresholdY} className="chart__threshold" />
          <text x={2} y={thresholdY - 3} className="chart__label">
            {Math.round(threshold * 100)}%
          </text>
          {visible.map((score, index) => {
            const next = visible[index + 1]
            if (!next || next.t - score.t > TICK_SECONDS * 2.5) return null
            return (
              <line
                key={`${score.t}-seg`}
                x1={x(score.t)}
                y1={y(score.probability)}
                x2={x(next.t)}
                y2={y(next.probability)}
                className={score.is_ad ? 'chart__line chart__line--ad' : 'chart__line'}
              />
            )
          })}
          {visible.map((score) => (
            <circle
              key={score.t}
              cx={x(score.t)}
              cy={y(score.probability)}
              r={2.2}
              className={score.is_ad ? 'chart__dot chart__dot--ad' : 'chart__dot'}
            >
              <title>
                {formatTime(score.t)} · {(score.probability * 100).toFixed(0)}%
                {score.latency_ms != null ? ` · ${formatLatency(score.latency_ms)}` : ''}
              </title>
            </circle>
          ))}
          {showPlay && <line x1={playX} x2={playX} y1={0} y2={HEIGHT} className="chart__play" />}
        </svg>
      )}
    </section>
  )
}
