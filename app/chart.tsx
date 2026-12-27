import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Candle } from '../lib/market.ts'
import type { Position, Record, Trade } from '../lib/types.ts'
import { inR, moment, money } from './format.ts'
import { useT } from './i18n.ts'

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    if (ref.current) observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

/** Shortest stretch after registration that a chart shows, in seconds. */
export const YOUNG = 4 * 3600

const path = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')

/** Market price with the moment of registration as a hard line. What lies before it is hatched out. */
export function PriceChart(props: { record: Record; trades: Trade[]; live: Position | null; candles: Candle[]; height: number }) {
  const { record, trades, live, candles, height } = props
  const { t, lang } = useT()
  const [ref, width] = useWidth()
  if (candles.length < 2) return <div ref={ref} style={{ height }} />

  const right = 58
  const bottom = 24
  const top = 30
  const from = candles[0].time
  // A young record gets empty room on the right: that is where its results will come.
  const to = Math.max(candles[candles.length - 1].time, live?.cursor ?? 0, record.finishedAt || record.registeredAt + YOUNG)
  const lows = candles.map((c) => c.close)
  let [low, high] = [Math.min(...lows), Math.max(...lows)]
  const pad = (high - low) * 0.08 || high * 0.001
  low -= pad
  high += pad
  const x = (time: number) => ((time - from) / (to - from)) * (width - right)
  const y = (price: number) => top + (1 - (price - low) / (high - low)) * (height - top - bottom)
  const line = candles.map((c): [number, number] => [x(c.time), y(c.close)])
  const newest = candles[candles.length - 1]
  const start = Math.max(0, x(record.registeredAt))
  const inside = (time: number) => time >= from
  const ticks = [0.12, 0.5, 0.88].map((f) => low + (high - low) * f)
  const labelLeft = start > 150

  return (
    <div ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={t.chartTitle}>
          <defs>
            <pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="7" stroke="var(--ink-4)" strokeWidth="1" />
            </pattern>
          </defs>
          {ticks.map((p) => (
            <g key={p}>
              <line x1="0" x2={width - right} y1={y(p)} y2={y(p)} stroke="var(--line)" />
              <text x={width - right + 8} y={y(p) + 4} className="axis">{money(p, lang)}</text>
            </g>
          ))}
          <path d={path(line)} fill="none" stroke="var(--ink-2)" strokeWidth="1.5" strokeLinejoin="round" />
          <rect x="0" y={top - 6} width={start} height={height - top - bottom + 6} fill="var(--bg)" opacity="0.62" />
          <rect x="0" y={top - 6} width={start} height={height - top - bottom + 6} fill="url(#hatch)" />
          <line x1={start} x2={start} y1={8} y2={height - bottom} stroke="var(--brand)" strokeWidth="2" />
          <text x={labelLeft ? start - 8 : start + 8} y={18} textAnchor={labelLeft ? 'end' : 'start'} className="chart-note">
            {labelLeft ? `${t.before}: ${t.beforeNote}` : t.registered}
          </text>
          {trades.filter((tr) => tr.reason !== 'unverified' && inside(tr.entryAt)).map((tr) => (
            <g key={tr.no}>
              <title>{`#${tr.no} ${inR(tr.r, lang)}`}</title>
              <line x1={x(tr.entryAt)} y1={y(tr.entry)} x2={x(tr.exitAt)} y2={y(tr.exit)} stroke={tr.r > 0 ? 'var(--pos)' : 'var(--neg)'} strokeWidth="2.5" />
              <circle cx={x(tr.entryAt)} cy={y(tr.entry)} r="3.5" fill="var(--bg)" stroke={tr.r > 0 ? 'var(--pos)' : 'var(--neg)'} strokeWidth="2" />
              <circle cx={x(tr.exitAt)} cy={y(tr.exit)} r="3.5" fill={tr.r > 0 ? 'var(--pos)' : 'var(--neg)'} />
            </g>
          ))}
          {!record.finishedAt && <circle cx={x(newest.time)} cy={y(newest.close)} r="3" fill="var(--ink)" />}
          {live && live.phase !== 'opening' && (
            <g>
              <line x1={x(live.entryAt)} x2={width - right} y1={y(live.entry)} y2={y(live.entry)} stroke="var(--pos)" strokeDasharray="3 4" />
              <circle cx={x(live.entryAt)} cy={y(live.entry)} r="4" fill="var(--bg)" stroke="var(--pos)" strokeWidth="2" />
            </g>
          )}
          <text x="0" y={height - 6} className="axis">{moment(from, lang)}</text>
          <text x={width - right} y={height - 6} textAnchor="end" className="axis">{moment(to, lang)}</text>
        </svg>
      )}
    </div>
  )
}

/** Running total in R, one step per trade. */
export function CurveChart({ trades, height }: { trades: Trade[]; height: number }) {
  const { lang } = useT()
  const [ref, width] = useWidth()
  let sum = 0
  const totals = [0, ...trades.map((tr) => (sum += tr.r))]
  const low = Math.min(...totals)
  const high = Math.max(...totals)
  const right = 58
  const span = high - low || 1
  const x = (i: number) => 4 + (i / (totals.length - 1 || 1)) * (width - right - 8)
  const y = (v: number) => 14 + (1 - (v - low) / span) * (height - 28)
  const last = totals[totals.length - 1]
  let labels: ReactNode = null
  if (width > 0) {
    const zeroClear = Math.abs(y(0) - y(last)) > 16
    labels = (
      <>
        {zeroClear && <text x={width - right + 8} y={y(0) + 4} className="axis">0R</text>}
        <text x={width - right + 8} y={y(last) + 4} className="axis strong">{inR(last, lang)}</text>
      </>
    )
  }
  return (
    <div ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={inR(last, lang)}>
          <line x1="0" x2={width - right} y1={y(0)} y2={y(0)} stroke="var(--line-2)" />
          <path d={path(totals.map((v, i) => [x(i), y(v)]))} fill="none" stroke={last >= 0 ? 'var(--pos)' : 'var(--neg)'} strokeWidth="2" strokeLinejoin="round" />
          {totals.length < 60 && totals.map((v, i) => i > 0 && <circle key={i} cx={x(i)} cy={y(v)} r="3" fill={v >= totals[i - 1] ? 'var(--pos)' : 'var(--neg)'} />)}
          {labels}
        </svg>
      )}
    </div>
  )
}
