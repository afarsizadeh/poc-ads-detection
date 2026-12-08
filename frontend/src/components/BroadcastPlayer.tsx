import { useEffect, useRef, useState } from 'react'
import Hls from 'hls.js'
import type { Quality, StreamInfo } from '../types'
import { AdBlueScreen } from './AdBlueScreen'

/** Level index for a quality choice; -1 hands control back to hls.js ABR. */
function pickLevel(hls: Hls, quality: Quality | 'preview'): number {
  const withVideo = hls.levels
    .map((level, index) => ({ index, height: level.height || 0 }))
    .filter((level) => level.height > 0)
    .sort((a, b) => a.height - b.height)
  if (quality === 'auto' || withVideo.length < 2) return -1
  if (quality === 'low' || quality === 'preview') return withVideo[0].index
  if (quality === 'high') return withVideo[withVideo.length - 1].index
  return ([...withVideo].reverse().find((level) => level.height <= 480) ?? withVideo[0]).index
}

export interface PlaybackTimes {
  live: number
  buffer: number
  holding: boolean
}

interface Props {
  stream: StreamInfo
  showAd: boolean
  adProbability: number
  delaySeconds: number
  onClock: (times: PlaybackTimes, liveVideo: HTMLVideoElement) => void
  bufferRef: React.RefObject<HTMLVideoElement | null>
  quality: Quality
  onSkip?: () => void
}

const STALL_MS = 15000

function attachHls(
  video: HTMLVideoElement,
  stream: StreamInfo,
  onFatal: (message: string) => void,
  quality: () => Quality | 'preview',
  delayed: boolean,
  onHls?: (hls: Hls | null) => void,
) {
  const src = stream.url
  let hls: Hls | null = null
  let retryTimer = 0
  let retries = 0

  if (Hls.isSupported()) {
    hls = new Hls({
      enableWorker: true,
      lowLatencyMode: stream.kind === 'live' && !delayed,
      ...(delayed
        ? {
            liveSyncDuration: 12,
            liveMaxLatencyDuration: 50,
            maxLiveSyncPlaybackRate: 1,
            backBufferLength: 20,
          }
        : {}),
      xhrSetup: (xhr) => {
        xhr.withCredentials = false
      },
    })
    hls.loadSource(src)
    hls.attachMedia(video)
    onHls?.(hls)
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      retries = 0
      hls!.currentLevel = pickLevel(hls!, quality())
      if (video.autoplay) void video.play().catch(() => undefined)
    })
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal || !hls) return
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        retries += 1
        window.clearTimeout(retryTimer)
        const wait = Math.min(4000, 800 + retries * 200)
        retryTimer = window.setTimeout(() => hls?.startLoad(), wait)
        return
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && retries < 4) {
        retries += 1
        hls.recoverMediaError()
        return
      }
      onFatal('This channel stopped sending video')
    })
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = src
    if (video.autoplay) void video.play().catch(() => undefined)
  } else {
    onFatal('This browser cannot play HLS')
  }

  return () => {
    window.clearTimeout(retryTimer)
    onHls?.(null)
    if (hls) hls.destroy()
    video.removeAttribute('src')
    video.load()
  }
}

export function BroadcastPlayer({
  stream,
  showAd,
  adProbability,
  delaySeconds,
  onClock,
  bufferRef,
  quality,
  onSkip,
}: Props) {
  const liveRef = useRef<HTMLVideoElement | null>(null)
  const localBufferRef = useRef<HTMLVideoElement | null>(null)
  const pipRef = useRef<HTMLCanvasElement | null>(null)
  const bufferHlsRef = useRef<Hls | null>(null)
  const qualityRef = useRef(quality)
  const delayRef = useRef(delaySeconds)
  const lastSeekRef = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [liveOn, setLiveOn] = useState(false)
  const [stalled, setStalled] = useState(false)
  const [label, setLabel] = useState({ live: 0, buffer: 0, holding: true })

  delayRef.current = delaySeconds

  useEffect(() => {
    const live = liveRef.current
    const buffer = localBufferRef.current
    if (!live || !buffer) return
    bufferRef.current = buffer
    setError(null)
    setLiveOn(false)
    setStalled(false)
    setLabel({ live: 0, buffer: 0, holding: true })
    const pip = pipRef.current
    pip?.getContext('2d')?.clearRect(0, 0, pip.width, pip.height)
    const stallTimer = window.setTimeout(() => setStalled(true), STALL_MS)

    const detachLive = attachHls(live, stream, setError, () => 'preview', false)
    const detachBuffer = attachHls(
      buffer,
      stream,
      setError,
      () => qualityRef.current,
      stream.kind === 'live',
      (hls) => {
        bufferHlsRef.current = hls
      },
    )
    const onPlaying = () => {
      window.clearTimeout(stallTimer)
      setStalled(false)
      setLiveOn(true)
    }
    live.addEventListener('playing', onPlaying)

    return () => {
      window.clearTimeout(stallTimer)
      live.removeEventListener('playing', onPlaying)
      detachLive()
      detachBuffer()
    }
  }, [stream, bufferRef])

  useEffect(() => {
    qualityRef.current = quality
    const hls = bufferHlsRef.current
    if (hls && hls.levels.length) hls.nextLevel = pickLevel(hls, quality)
  }, [quality])

  useEffect(() => {
    let raf = 0
    let labelAt = 0
    const tick = () => {
      const live = liveRef.current
      const buffer = localBufferRef.current
      if (live && buffer) {
        const liveT = live.currentTime || 0
        const delayNow = delayRef.current
        const holding = liveT + 0.05 < delayNow
        if (holding) {
          if (!buffer.paused) buffer.pause()
        } else {
          const target = Math.max(0, liveT - delayNow)
          const drifted = Math.abs((buffer.currentTime || 0) - target) > 0.6
          const nowMs = performance.now()
          if (drifted && nowMs - lastSeekRef.current > 1200) {
            lastSeekRef.current = nowMs
            buffer.currentTime = target
          }
          if (buffer.paused) void buffer.play().catch(() => undefined)
        }
        const bufferT = holding ? 0 : buffer.currentTime || 0
        const pip = pipRef.current
        if (pip && !holding && buffer.readyState >= 2 && buffer.videoWidth > 0) {
          pip.getContext('2d')?.drawImage(buffer, 0, 0, pip.width, pip.height)
        }
        onClock({ live: liveT, buffer: bufferT, holding }, live)
        const now = performance.now()
        if (now - labelAt > 200) {
          labelAt = now
          setLabel({ live: liveT, buffer: bufferT, holding })
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [onClock])

  const behind = label.holding ? 'Filling buffer' : `${Math.round(delaySeconds)}s behind`

  return (
    <div className="player">
      <div className="player__chrome">
        <div className="player__tags">
          <span className={`dot ${!label.holding && liveOn ? 'is-live' : ''}`} />
          <span>Buffer</span>
          <span className="sep" />
          <span>{behind}</span>
          <span className="sep" />
          <span>{stream.name}</span>
        </div>
      </div>
      <div className="player__stage app-frame">
        <video
          ref={localBufferRef}
          className="player__video"
          playsInline
          muted
          autoPlay
          controls={false}
          crossOrigin="anonymous"
        />
        <AdBlueScreen active={showAd} probability={adProbability} clock={label.buffer} />
        <video
          ref={liveRef}
          className="player__capture"
          playsInline
          muted
          autoPlay
          controls={false}
          crossOrigin="anonymous"
          aria-hidden
          tabIndex={-1}
        />
        <div className="player__live">
          <canvas ref={pipRef} width={320} height={180} aria-label="Original broadcast, same delay" />
          <span className="player__live-tag">
            <span className={`dot ${liveOn && !label.holding ? 'is-live' : ''}`} />
            Original · {Math.round(delaySeconds)}s
          </span>
        </div>
        {(!liveOn || label.holding || error) && (
          <div className="player__tune" role="status" aria-live="polite">
            {stream.logo ? (
              <img className="player__tune-logo" src={stream.logo} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span className="player__tune-logo player__tune-logo--blank" aria-hidden>
                {stream.name.slice(0, 1)}
              </span>
            )}
            <strong className="player__tune-name">{stream.name}</strong>
            <span className="player__tune-state">
              {error
                ? error
                : stalled
                  ? 'Not responding. The channel may be offline.'
                  : !liveOn
                    ? 'Tuning in…'
                    : `Filling buffer · ${Math.max(0, Math.ceil(delaySeconds - label.live))}s`}
            </span>
            {!error && !stalled && (
              <span className="player__tune-bar" aria-hidden>
                <span
                  style={{
                    width: liveOn ? `${Math.min(100, (label.live / delaySeconds) * 100)}%` : '8%',
                  }}
                />
              </span>
            )}
            {(error || stalled) && onSkip && (
              <button type="button" className="btn btn--solid" onClick={onSkip}>
                Skip to next channel
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
