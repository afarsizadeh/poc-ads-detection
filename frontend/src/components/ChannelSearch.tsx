import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchCatalogFacets, searchCatalog, type CatalogFacets } from '../lib/api'
import type { StreamInfo } from '../types'

interface Props {
  currentUrl?: string
  onPick: (stream: StreamInfo) => void
}

export function ChannelSearch({ currentUrl, onPick }: Props) {
  const [open, setOpen] = useState(false)
  const [facets, setFacets] = useState<CatalogFacets | null>(null)
  const facetsRef = useRef<CatalogFacets | null>(null)
  const [q, setQ] = useState('')
  const [country, setCountry] = useState('')
  const [category, setCategory] = useState('')
  const [countryFilter, setCountryFilter] = useState('')
  const [results, setResults] = useState<StreamInfo[]>([])
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')
      if (e.key === '/' && !typing && !open) {
        e.preventDefault()
        setOpen(true)
      }
      if (e.key === 'Escape' && open) close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    if (facetsRef.current?.total && !facetsRef.current.loading) return
    let stop = false
    let timer = 0
    const load = () =>
      fetchCatalogFacets()
        .then((f) => {
          if (stop) return
          facetsRef.current = f
          setFacets(f)
          if (f.loading || !f.total) timer = window.setTimeout(load, 1500)
        })
        .catch(() => {
          if (!stop) timer = window.setTimeout(load, 3000)
        })
    void load()
    return () => {
      stop = true
      window.clearTimeout(timer)
    }
  }, [open])

  const catalogReady = Boolean(facets?.total)
  useEffect(() => {
    if (!open || !catalogReady) return
    const ctrl = new AbortController()
    setBusy(true)
    const timer = window.setTimeout(() => {
      searchCatalog({ q, country, category }, ctrl.signal)
        .then((r) => {
          setResults(r.results)
          setTotal(r.total)
          setActive(0)
        })
        .catch(() => undefined)
        .finally(() => {
          if (!ctrl.signal.aborted) setBusy(false)
        })
    }, 160)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [open, catalogReady, q, country, category])

  const countries = useMemo(() => {
    const list = facets?.countries ?? []
    const f = countryFilter.trim().toLowerCase()
    return f ? list.filter((c) => c.name.toLowerCase().includes(f) || c.code.toLowerCase() === f) : list
  }, [facets, countryFilter])

  function close() {
    setOpen(false)
    triggerRef.current?.focus()
  }

  const pick = (s: StreamInfo) => {
    onPick(s)
    close()
  }

  const countryName = facets?.countries.find((c) => (c.code || 'INT') === (country || '_'))?.name

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn--tonal channel-search__trigger"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Search every channel ( / )"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
          <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M20 20l-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        Search channels
        <kbd>/</kbd>
      </button>

      {open && (
        <div className="mega" role="dialog" aria-modal="true" aria-label="Search all IPTV channels">
          <button type="button" className="mega__scrim" aria-label="Close search" onClick={close} tabIndex={-1} />
          <div className="mega__panel">
            <div className="mega__head">
              <label className="mega__search">
                <span className="sr-only">Channel name</span>
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden>
                  <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
                  <path d="M20 20l-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
                <input
                  ref={inputRef}
                  type="search"
                  value={q}
                  placeholder={catalogReady ? `Search ${facets!.total.toLocaleString()} channels` : 'Loading the catalogue…'}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setActive((i) => Math.min(results.length - 1, i + 1))
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setActive((i) => Math.max(0, i - 1))
                    }
                    if (e.key === 'Enter' && results[active]) pick(results[active])
                  }}
                />
              </label>
              <button type="button" className="btn btn--tonal" onClick={close}>
                Close <kbd>Esc</kbd>
              </button>
            </div>

            <div className="mega__chips" role="group" aria-label="Category">
              <button type="button" className={category === '' ? 'is-on' : ''} onClick={() => setCategory('')}>
                All
              </button>
              {(facets?.categories ?? []).map((c) => (
                <button
                  key={c.name}
                  type="button"
                  className={category === c.name ? 'is-on' : ''}
                  onClick={() => setCategory(category === c.name ? '' : c.name)}
                >
                  {c.name}
                </button>
              ))}
            </div>

            <div className="mega__body">
              <nav className="mega__countries" aria-label="Country">
                <input
                  type="search"
                  className="mega__country-filter"
                  placeholder="Filter countries"
                  aria-label="Filter countries"
                  value={countryFilter}
                  onChange={(e) => setCountryFilter(e.target.value)}
                />
                <ul>
                  <li>
                    <button type="button" className={country === '' ? 'is-on' : ''} onClick={() => setCountry('')}>
                      <span>🌐 All countries</span>
                      <span className="mono">{facets?.total ?? ''}</span>
                    </button>
                  </li>
                  {countries.map((c) => {
                    const code = c.code || 'INT'
                    return (
                      <li key={code}>
                        <button
                          type="button"
                          className={country === code ? 'is-on' : ''}
                          onClick={() => setCountry(code)}
                        >
                          <span>
                            {c.flag || '🌐'} {c.name}
                          </span>
                          <span className="mono">{c.count}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </nav>

              <div className="mega__results" aria-busy={busy}>
                <div className="mega__summary" aria-live="polite">
                  {!catalogReady
                    ? facets?.error
                      ? 'Could not reach iptv-org. Retrying…'
                      : 'Loading the iptv-org catalogue…'
                    : `${total.toLocaleString()} channels${country ? ` in ${countryName ?? country}` : ''}${
                        category ? ` · ${category}` : ''
                      }${total > results.length ? ` · showing ${results.length}` : ''}`}
                </div>
                {catalogReady && results.length === 0 && !busy && (
                  <p className="mega__empty">No channel matches. Try a shorter name or another country.</p>
                )}
                <ul className={`mega__grid ${busy ? 'is-busy' : ''}`}>
                  {results.map((s, i) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        className={`mega__card ${i === active ? 'is-active' : ''} ${
                          s.url === currentUrl ? 'is-current' : ''
                        }`}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => pick(s)}
                      >
                        {s.logo ? (
                          <img src={s.logo} alt="" loading="lazy" referrerPolicy="no-referrer" />
                        ) : (
                          <span className="mega__logo-blank" aria-hidden>
                            {s.name.slice(0, 1)}
                          </span>
                        )}
                        <span className="mega__card-text">
                          <strong>{s.name}</strong>
                          <span>
                            {s.flag} {s.note}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
