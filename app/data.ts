import { useCallback, useEffect, useState } from 'react'
import { fetchCandles, TIMEFRAMES, type Candle } from '../lib/market.ts'
import { Registry } from '../lib/registry.ts'
import { YOUNG } from './chart.tsx'
import type { Position, Record, Trade } from '../lib/types.ts'

export const reader = new Registry()

export interface Loaded<T> {
  data?: T
  failed: boolean
  reload: () => void
}

/** Loads once, reloads on request, and keeps the old data on screen while it does. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], everySeconds = 0): Loaded<T> {
  const [state, setState] = useState<{ data?: T; failed: boolean }>({ failed: false })
  const [round, setRound] = useState(0)
  const reload = useCallback(() => setRound((n) => n + 1), [])
  useEffect(() => {
    let current = true
    load().then(
      (data) => current && setState({ data, failed: false }),
      (error) => {
        console.error(error)
        if (current) setState((s) => ({ ...s, failed: true }))
      },
    )
    const timer = everySeconds ? setTimeout(reload, everySeconds * 1000) : 0
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [...deps, round])
  return { ...state, reload }
}

export interface RecordView {
  record: Record
  trades: Trade[]
  live: Position | null
  /** For the chart: `time` is the moment of the closing price. */
  candles: Candle[]
}

export async function loadRecord(id: number): Promise<RecordView> {
  const record = await reader.record(id)
  const now = Date.now() / 1000
  const end = record.finishedAt || now
  // The part before registration takes about a quarter of the chart.
  const span = Math.max(end - record.registeredAt, YOUNG)
  const from = record.registeredAt - span / 3
  const hours = (end - from) / 3600
  const step = hours < 40 ? '5m' : hours < 140 ? '15m' : hours < 1200 ? '1h' : '1d'
  const [trades, live, candles] = await Promise.all([
    reader.trades(id, record.score.trades),
    reader.position(id),
    // The chart is decoration: without it the record is still complete.
    fetchCandles(record.terms.asset, step, from, end).then(
      (list) => list.map((c) => ({ ...c, time: c.time + TIMEFRAMES[step] })),
      () => [],
    ),
  ])
  return { record, trades, live, candles }
}
