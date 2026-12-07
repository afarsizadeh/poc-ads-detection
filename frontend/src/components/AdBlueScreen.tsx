const ADS = [
  {
    brand: 'Northline Tools',
    line: 'Cut once. Measure never twice.',
    cta: 'Shop the kit',
  },
  {
    brand: 'Harbor Roast',
    line: 'Whole-bean coffee for late edits.',
    cta: 'Order a bag',
  },
  {
    brand: 'Clearpath Transit',
    line: 'City passes that work on every line.',
    cta: 'Get a pass',
  },
]

interface Props {
  active: boolean
  probability: number
  clock: number
}

export function AdBlueScreen({ active, probability, clock }: Props) {
  const ad = ADS[Math.floor(clock / 8) % ADS.length]

  return (
    <div className={`blue-slot ${active ? 'is-on' : ''}`} aria-hidden={!active}>
      {active && (
        <>
          <div className="blue-slot__grid" />
          <div className="blue-slot__mark">AD SLOT</div>
          <div className="blue-slot__card">
            <p className="eyebrow">{ad.brand}</p>
            <h3>{ad.line}</h3>
            <span className="btn btn--solid btn--ghost-on-blue">{ad.cta}</span>
          </div>
          <div className="blue-slot__meta">
            <span>Replacement feed</span>
            <span>p(ad) {(probability * 100).toFixed(0)}%</span>
            <span>Buffer 10 s</span>
          </div>
        </>
      )}
    </div>
  )
}
