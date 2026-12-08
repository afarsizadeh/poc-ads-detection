import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  decideFrame,
  fetchModels,
  fetchStreams,
  selectModel,
  startModel,
  subscribeModelProgress,
} from '../lib/api'
import { ChannelPicker } from './ChannelPicker'
import { ChannelSearch } from './ChannelSearch'
import {
  formatLatency,
  mergeOverlapping,
  latestDecision,
  confirmAds,
  scoreAt,
  slotsFromScores,
  splitSlot,
  toggleSlotKind,
  trimTicks,
  uid,
} from '../lib/timeline'
import type {
  DecisionTick,
  ModelName,
  ModelStatus,
  Quality,
  ScorePoint,
  StreamInfo,
  TimelineSlot,
} from '../types'
import { AD_THRESHOLD, BUFFER_SECONDS, TICK_SECONDS } from '../types'

function stored<T>(key: string, fallback: T, valid: (v: unknown) => boolean): T {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw == null) return fallback
    const value = JSON.parse(raw)
    return valid(value) ? (value as T) : fallback
  } catch {
    return fallback
  }
}
import { BroadcastPlayer, type PlaybackTimes } from './BroadcastPlayer'
import { DecisionLog } from './DecisionLog'
import { ScoreChart } from './ScoreChart'
import { ModelProgress } from './ModelProgress'
import { TimelineEditor } from './TimelineEditor'

export function Studio() {
  const bufferRef = useRef<HTMLVideoElement | null>(null)
  const liveRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const lastTickRef = useRef(0)
  const decidingRef = useRef(false)
  const bufferTimeRef = useRef(0)
  const queueRef = useRef<{ t: number; dataUrl: string }[]>([])
  const generationRef = useRef(0)

  const [streams, setStreams] = useState<StreamInfo[]>([])
  const [streamId, setStreamId] = useState('slotcast')
  const [model, setModel] = useState<ModelStatus | null>(null)
  const [playhead, setPlayhead] = useState(0)
  const [ticks, setTicks] = useState<DecisionTick[]>([])
  const [scores, setScores] = useState<ScorePoint[]>([])
  const [manualSlots, setManualSlots] = useState<TimelineSlot[]>([])
  const [running, setRunning] = useState(true)
  const [lastProb, setLastProb] = useState(0)
  const [juliaMs, setJuliaMs] = useState<number | null>(null)
  const [holding, setHolding] = useState(true)
  const [modelName, setModelName] = useState<ModelName>('minus')
  const [threshold, setThreshold] = useState(() =>
    stored('slotcast.threshold', AD_THRESHOLD, (v) => typeof v === 'number' && v >= 0.05 && v <= 0.99),
  )
  const [quality, setQuality] = useState<Quality>(() =>
    stored<Quality>('slotcast.quality', 'low', (v) => ['low', 'medium', 'high', 'auto'].includes(v as string)),
  )
  const thresholdRef = useRef(threshold)
  thresholdRef.current = threshold

  useEffect(() => {
    window.localStorage.setItem('slotcast.threshold', JSON.stringify(threshold))
  }, [threshold])
  useEffect(() => {
    window.localStorage.setItem('slotcast.quality', JSON.stringify(quality))
  }, [quality])

  const judgedScores = useMemo(() => confirmAds(scores, threshold), [scores, threshold])
  const judgedTicks = useMemo(
    () =>
      ticks.map((tick) => {
        if (tick.pending) return tick
        const match = judgedScores.find((score) => Math.abs(score.t - tick.t) <= 0.05)
        return { ...tick, is_ad: match ? match.is_ad : false }
      }),
    [ticks, judgedScores],
  )
  const modelLabel = model?.label ?? (modelName === 'minus' ? 'Minus v0.3' : 'Julia 2')

  useEffect(() => {
    generationRef.current += 1
    queueRef.current = []
    lastTickRef.current = 0
    setTicks([])
    setScores([])
    setJuliaMs(null)
  }, [streamId, modelName])

  const switchModel = (name: ModelName) => {
    setModelName(name)
    setModel(null)
    void selectModel(name).then(setModel).catch(() => undefined)
  }

  useEffect(() => {
    void fetchStreams()
      .then((s) => {
        setStreams(s)
        if (s[0]) setStreamId(s[0].id)
      })
      .catch(() => {
        setStreams([
          {
            id: 'slotcast',
            name: 'Slotcast live',
            url: '/api/live/playlist.m3u8',
            kind: 'live',
            note: 'Local live reel',
          },
        ])
      })
    void fetchModels()
      .then((m) => setModelName(m.active))
      .catch(() => undefined)
    void startModel().then(setModel).catch(() => undefined)
    return subscribeModelProgress(setModel)
  }, [])

  const [picked, setPicked] = useState<StreamInfo[]>([])
  const allStreams = useMemo(() => [...streams, ...picked], [streams, picked])
  const pickFromCatalog = (s: StreamInfo) => {
    const known = allStreams.find((x) => x.url === s.url)
    if (known) {
      setStreamId(known.id)
      return
    }
    setPicked((prev) => [...prev, s])
    setStreamId(s.id)
  }
  const stream = allStreams.find((s) => s.id === streamId) ?? allStreams[0]

  const autoSlots = useMemo(() => slotsFromScores(judgedScores), [judgedScores])
  const slots = useMemo(
    () => mergeOverlapping([...autoSlots, ...manualSlots]),
    [autoSlots, manualSlots],
  )

  const manualCover = slots.find(
    (slot) => slot.source === 'manual' && playhead >= slot.start && playhead < slot.end,
  )
  const decision = latestDecision(judgedTicks, playhead)
  const covering = scoreAt(judgedScores, playhead)
  const showAd = manualCover ? manualCover.kind === 'ad' : Boolean(covering?.is_ad)

  const pump = useCallback(() => {
    if (decidingRef.current) return
    const bufferT = bufferTimeRef.current
    const useful = queueRef.current.filter((job) => job.t + TICK_SECONDS > bufferT)
    let job: { t: number; dataUrl: string } | undefined
    let skipped: number[] = []
    if (useful.length > 3) {
      job = useful[useful.length - 1]
      skipped = useful.slice(0, -1).map((item) => item.t)
      queueRef.current = []
    } else {
      queueRef.current = useful
      job = queueRef.current.shift()
    }
    if (!job) return
    if (skipped.length) {
      const drop = new Set(skipped)
      setTicks((prev) => prev.filter((tick) => !(tick.pending && drop.has(tick.t))))
    }
    const generation = generationRef.current
    const channel = streamId
    decidingRef.current = true
    void decideFrame(job.dataUrl, job.t, channel, thresholdRef.current)
      .then((result) => {
        if (generationRef.current !== generation) return
        setLastProb(result.probability)
        if (result.source !== 'heuristic') setJuliaMs(result.latency_ms)
        setScores((prev) => {
          const point = {
            t: result.t,
            probability: result.probability,
            is_ad: result.is_ad,
            source: result.source,
            latency_ms: result.latency_ms,
          }
          const next = [...prev.filter((score) => Math.abs(score.t - result.t) > 0.05), point]
          next.sort((a, b) => a.t - b.t)
          const last = next[next.length - 1]?.t ?? 0
          return next.filter((score) => score.t >= last - 120)
        })
        setTicks((prev) => {
          const next = prev.some((tick) => tick.t === job.t)
            ? prev.map((tick) => (tick.t === job.t ? { ...result, pending: false } : tick))
            : [...prev, { ...result, pending: false }]
          return trimTicks(next, bufferTimeRef.current)
        })
      })
      .catch(() => {
        /* leave the row as scoring until the buffer plays past it */
      })
      .finally(() => {
        decidingRef.current = false
        if (generationRef.current === generation) pump()
      })
  }, [streamId])

  const enqueueFrame = useCallback(
    (t: number, video: HTMLVideoElement) => {
      if (video.readyState < 2 || video.videoWidth === 0) return false
      let canvas = canvasRef.current
      if (!canvas) {
        canvas = document.createElement('canvas')
        canvasRef.current = canvas
      }
      const w = 480
      const h = Math.round((video.videoHeight / video.videoWidth) * w) || 270
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return false
      ctx.drawImage(video, 0, 0, w, h)
      const dataUrl = canvas.toDataURL('image/jpeg', 0.72)
      const pending: DecisionTick = {
        t,
        is_ad: false,
        probability: 0,
        confidence: 0,
        source: modelName,
        latency_ms: 0,
        message: 'Scoring',
        pending: true,
      }
      setTicks((prev) => trimTicks([...prev.filter((tick) => tick.t !== t), pending], bufferTimeRef.current))
      queueRef.current.push({ t, dataUrl })
      pump()
      return true
    },
    [pump, modelName],
  )

  const onClock = useCallback(
    (times: PlaybackTimes, video: HTMLVideoElement) => {
      liveRef.current = video
      bufferTimeRef.current = times.buffer
      setPlayhead(times.buffer)
      setHolding(times.holding)
      if (running && times.live - lastTickRef.current >= TICK_SECONDS) {
        if (enqueueFrame(times.live, video)) lastTickRef.current = times.live
      }
      setTicks((prev) => {
        const trimmed = trimTicks(prev, times.buffer)
        if (trimmed.length === prev.length && trimmed.every((tick, i) => tick === prev[i])) return prev
        return trimmed
      })
    },
    [enqueueFrame, running],
  )

  const duration = useMemo(() => {
    const v = bufferRef.current?.duration
    if (v && Number.isFinite(v)) return v
    const maxEnd = slots.reduce((m, s) => Math.max(m, s.end), 0)
    return Math.max(maxEnd, playhead + 20, 60)
  }, [slots, playhead])

  const seek = (t: number) => {
    const buffer = bufferRef.current
    const live = liveRef.current
    const duration = buffer?.duration
    const next = Number.isFinite(duration) ? Math.min(Math.max(0, t), (duration as number) - 0.05) : Math.max(0, t)
    if (buffer) buffer.currentTime = next
    if (live) {
      const liveDuration = live.duration
      const liveTo = Number.isFinite(liveDuration)
        ? Math.min(next + BUFFER_SECONDS, liveDuration - 0.05)
        : next + BUFFER_SECONDS
      live.currentTime = Math.max(0, liveTo)
      lastTickRef.current = live.currentTime
    }
    queueRef.current = []
    generationRef.current += 1
    setTicks([])
    setScores([])
    setPlayhead(next)
    bufferTimeRef.current = next
  }

  return (
    <div className="studio" id="studio">
      <a className="skip-link" href="#picture">
        Skip to picture
      </a>
      <header className="studio__bar">
        <div className="brand">
          <span className="brand__mark" aria-hidden>
            S
          </span>
          <h1>Slotcast</h1>
        </div>
        <div className="status-row">
          <div className={`status-chip ${showAd ? 'is-ad' : holding ? '' : 'is-ok'}`}>
            {holding ? 'Filling buffer' : showAd ? 'Ad slot' : 'Programme'}
          </div>
          <div className="status-chip mono">p(ad) {(lastProb * 100).toFixed(0)}%</div>
          <div className="status-chip">
            {TICK_SECONDS}s tick · {BUFFER_SECONDS}s buffer
          </div>
          <div
            className={`status-chip mono ${model?.status === 'ready' ? 'is-ok' : ''}`}
            title={`How long ${modelLabel} took on the last frame`}
          >
            {model?.status !== 'ready'
              ? (model?.status ?? 'model')
              : juliaMs == null
                ? `${modelLabel} —`
                : `${modelLabel} ${formatLatency(juliaMs)}`}
          </div>
        </div>
        <div className="studio__controls">
          <label className="select select--model">
            <span className="sr-only">Model</span>
            <select value={modelName} onChange={(e) => switchModel(e.target.value as ModelName)}>
              <option value="minus">Minus v0.3</option>
              <option value="julia2">Julia 2</option>
            </select>
          </label>
          <ChannelPicker streams={allStreams} value={streamId} onChange={setStreamId} />
          <ChannelSearch currentUrl={stream?.url} onPick={pickFromCatalog} />
          <button
            type="button"
            className={`btn ${running ? 'btn--tonal' : 'btn--solid'}`}
            onClick={() => setRunning((r) => !r)}
          >
            {running ? 'Pause detection' : 'Start detection'}
          </button>
        </div>
      </header>

      <div className="studio__grid">
        <div className="studio__main" id="picture">
          {stream && (
            <BroadcastPlayer
              stream={stream}
              showAd={showAd}
              adProbability={decision?.probability ?? lastProb}
              delaySeconds={BUFFER_SECONDS}
              onClock={onClock}
              bufferRef={bufferRef}
              quality={quality}
              onSkip={() => {
                const i = allStreams.findIndex((s) => s.id === stream.id)
                if (allStreams.length > 1) setStreamId(allStreams[(i + 1) % allStreams.length].id)
              }}
            />
          )}
        </div>

        <div className="studio__side">
          <ModelProgress
            status={model}
            threshold={threshold}
            onRetry={() => {
              void startModel(true).then(setModel)
            }}
          />
          <section className="settings" aria-label="Detection settings">
            <label className="settings__row" htmlFor="ad-threshold">
              <span>Ad threshold</span>
              <span className="mono">{Math.round(threshold * 100)}%</span>
            </label>
            <div className="settings__slider">
              <input
                id="ad-threshold"
                type="range"
                min={5}
                max={99}
                step={1}
                value={Math.round(threshold * 100)}
                onChange={(e) => setThreshold(Number(e.target.value) / 100)}
              />
              <button
                type="button"
                className="settings__reset"
                onClick={() => setThreshold(AD_THRESHOLD)}
                disabled={Math.round(threshold * 100) === Math.round(AD_THRESHOLD * 100)}
              >
                Reset to {Math.round(AD_THRESHOLD * 100)}%
              </button>
            </div>
            <div className="settings__row">
              <span id="quality-label">Picture quality</span>
            </div>
            <div className="segmented" role="radiogroup" aria-labelledby="quality-label">
              {(['low', 'medium', 'high', 'auto'] as const).map((q) => (
                <button
                  key={q}
                  type="button"
                  role="radio"
                  aria-checked={quality === q}
                  className={quality === q ? 'is-on' : ''}
                  onClick={() => setQuality(q)}
                >
                  {q === 'low' ? 'Low' : q === 'medium' ? '480p' : q === 'high' ? 'Best' : 'Auto'}
                </button>
              ))}
            </div>
          </section>
          <ScoreChart scores={judgedScores} playhead={playhead} title={modelLabel} threshold={threshold} />
          <DecisionLog ticks={judgedTicks} bufferSeconds={BUFFER_SECONDS} />
        </div>
      </div>

      <TimelineEditor
        slots={slots}
        threshold={threshold}
        scores={judgedScores}
        juliaMs={juliaMs}
        modelLabel={modelLabel}
        playhead={playhead}
        duration={duration}
        onSeek={seek}
        onToggle={(id) => {
          setManualSlots((prev) => {
            const inManual = prev.some((s) => s.id === id)
            if (inManual) return toggleSlotKind(prev, id)
            const auto = autoSlots.find((s) => s.id === id)
            if (!auto) return prev
            return [
              ...prev,
              {
                ...auto,
                id: uid('m'),
                kind: auto.kind === 'ad' ? 'programme' : 'ad',
                source: 'manual',
              },
            ]
          })
        }}
        onSplit={(id, at) => {
          setManualSlots((prev) => {
            const base = prev.length ? prev : autoSlots
            return splitSlot(base, id, at)
          })
        }}
        onAddRange={(kind, start, end) => {
          setManualSlots((prev) => [
            ...prev,
            { id: uid('m'), start, end, kind, source: 'manual' },
          ])
        }}
      />
    </div>
  )
}
