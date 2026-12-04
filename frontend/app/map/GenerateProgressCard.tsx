'use client'

import { useFlightPlanner } from './FlightPlannerContext'

const fmtLeft = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`)

/** Progress of Generate Route: the optimizer's phase, percentage and estimated time left (over the map). */
export function GenerateProgressCard() {
  const { isGeneratingRoute, generateProgress } = useFlightPlanner()
  if (!isGeneratingRoute || !generateProgress) return null
  const { fraction, label, secondsLeft } = generateProgress
  const pct = Math.round(fraction * 100)
  const starting = fraction === 0
  return (
    <div
      data-testid='generate-progress'
      style={{
        position: 'absolute',
        top: 12,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 1200,
        width: 'min(420px, calc(100vw - 24px))',
        background: 'white',
        borderRadius: 10,
        boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
        border: '1px solid #e0e0e0',
        padding: '10px 14px',
        fontSize: 13,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, gap: 12 }}>
        <span style={{ fontWeight: 600 }}>Generating route</span>
        <span style={{ color: '#6b7280', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          {starting ? '' : `${pct}%`}
          {!starting && secondsLeft != null && secondsLeft > 0.5 ? ` · ~${fmtLeft(secondsLeft)} left` : ''}
        </span>
      </div>
      <div
        role='progressbar'
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{ height: 8, borderRadius: 4, background: '#e5e7eb', overflow: 'hidden', position: 'relative' }}
      >
        {starting ? (
          <div className='generate-progress-indeterminate' />
        ) : (
          <div
            style={{
              height: '100%',
              width: `${pct}%`,
              background: '#2563eb',
              borderRadius: 4,
              transition: 'width 0.4s linear',
            }}
          />
        )}
      </div>
      <div data-testid='generate-progress-label' style={{ marginTop: 6, color: '#374151', fontSize: 12 }}>
        {label}
      </div>
      <style>{`
        .generate-progress-indeterminate {
          position: absolute; top: 0; bottom: 0; width: 30%; border-radius: 4px; background: #93c5fd;
          animation: generate-progress-slide 1.1s ease-in-out infinite;
        }
        @keyframes generate-progress-slide { from { left: -30%; } to { left: 100%; } }
      `}</style>
    </div>
  )
}
