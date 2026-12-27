/** Independent checks anyone can run against a record. Nothing here trusts Tradora or the trader. */
import { TICK } from './config.ts'
import { TIMEFRAMES, type Candle } from './market.ts'
import { conditionSeries, entryAt, type Strategy } from './rules.ts'
import type { Position, Record, Score, Side, Trade } from './types.ts'

/** Rounding in the contract is at most this far from exact arithmetic, per trade. */
const TOLERANCE_R = 0.0002

/** First oracle tick whose whole price window lies after a signal. */
export const firstBlindTick = (signalAt: number) => Math.ceil((signalAt + TICK) / TICK) * TICK

export function tradeResult(t: Pick<Trade, 'side' | 'entry' | 'exit' | 'stopBps' | 'reason'>, costBps: number): number {
  if (t.reason === 'unverified') return -(t.stopBps + costBps) / t.stopBps
  const move = ((t.side === 'long' ? t.exit - t.entry : t.entry - t.exit) / t.entry) * 10_000
  return (move - costBps) / t.stopBps
}

/** Recalculates every result from the entry and exit prices and compares it with what the contract stored. */
export function checkArithmetic(record: Record, trades: Trade[]): string[] {
  const problems: string[] = []
  const total: Score = { trades: 0, wins: 0, unverified: 0, netR: 0, wonR: 0, lostR: 0, maxDrawdownR: 0 }
  let peak = 0
  for (const t of trades) {
    const r = tradeResult(t, record.terms.costBps)
    if (Math.abs(r - t.r) > TOLERANCE_R) problems.push(`Trade ${t.no}: stored ${t.r}R, recalculated ${r.toFixed(4)}R`)
    if (t.reason !== 'unverified' && t.entryAt < firstBlindTick(t.signalAt))
      problems.push(`Trade ${t.no}: filled at a price from before the signal could not know it`)
    if (t.signalAt < record.registeredAt) problems.push(`Trade ${t.no}: signal is older than the registration`)
    total.trades += 1
    total.wins += r > 0 ? 1 : 0
    total.unverified += t.reason === 'unverified' ? 1 : 0
    total.netR += r
    if (r > 0) total.wonR += r
    else total.lostR -= r
    peak = Math.max(peak, total.netR)
    total.maxDrawdownR = Math.max(total.maxDrawdownR, peak - total.netR)
  }
  for (const key of Object.keys(total) as (keyof Score)[]) {
    if (Math.abs(total[key] - record.score[key]) > TOLERANCE_R * Math.max(1, trades.length))
      problems.push(`Score ${key}: stored ${record.score[key]}, recalculated ${total[key]}`)
  }
  return problems
}

export interface ReplayLine {
  /** Close of the candle that gave the signal, unix seconds. */
  at: number
  side: Side
  signal: 'entry' | 'exit'
  /**
   * matched: the rules gave this signal and it was sent.
   * missing: the rules gave a signal and nothing was sent. For entries only while no trade was live.
   * extra: a signal was sent that the rules did not give.
   */
  verdict: 'matched' | 'missing' | 'extra'
  tradeNo?: number
}

/** Time the engine has to send a signal after a candle closes, in seconds. */
const GRACE = 600

/**
 * Runs the published rules again on public candles and compares them with the signals on the ledger.
 * This answers the question a hash alone cannot: did the trader follow the registered rules, or pick and choose?
 * Exits count as much as entries: closing losers by hand would make any strategy look good.
 */
export function replay(strategy: Strategy, record: Record, trades: Trade[], live: Position | null, candles: Candle[]): ReplayLine[] {
  if (strategy.market !== record.terms.asset) throw new Error(`The rules are for ${strategy.market}, the record is for ${record.terms.asset}`)
  const step = TIMEFRAMES[strategy.timeframe]
  const signals = [...trades, ...(live ? [live] : [])].map((t) => ({ no: t.no, side: t.side, at: t.signalAt, stopBps: t.stopBps, targetBps: t.targetBps }))
  const busy = trades.map((t) => [t.signalAt, t.exitAt + 2 * TICK + GRACE])
  if (live) busy.push([live.signalAt, Infinity])
  const entry = conditionSeries(strategy.rules, candles, 'entry')
  const until = record.finishedAt || Math.min(Date.now() / 1000, record.terms.endsAt)
  const used = new Set<number>()
  const lines: ReplayLine[] = []

  candles.forEach((candle, i) => {
    const at = candle.time + step
    if (!entry[i] || at < record.registeredAt || at + GRACE > until) return
    const want = entryAt(strategy.rules, candles, i)
    if (!want) return
    const sent = signals.find((s) => s.at >= at && s.at <= at + GRACE)
    if (sent && sent.side === want.side && close(sent.stopBps, want.stopBps) && close(sent.targetBps, want.targetBps)) {
      used.add(sent.no)
      lines.push({ at, side: want.side, signal: 'entry', verdict: 'matched', tradeNo: sent.no })
    } else if (!sent && !busy.some(([from, to]) => at >= from && at < to)) {
      lines.push({ at, side: want.side, signal: 'entry', verdict: 'missing' })
    }
  })
  for (const s of signals) if (!used.has(s.no)) lines.push({ at: s.at, side: s.side, signal: 'entry', verdict: 'extra', tradeNo: s.no })

  const exits = conditionSeries(strategy.rules, candles, 'exit')
  const checkExit = (t: Trade | Position, sent: [number, number] | null, end: number) => {
    const due = candles.findIndex((c, i) => exits[i] && c.time + step > t.signalAt)
    const at = due < 0 ? Infinity : candles[due].time + step
    const line = { side: t.side, signal: 'exit' as const, tradeNo: t.no }
    if (sent && at <= sent[1] && at >= sent[0] - GRACE) lines.push({ ...line, at, verdict: 'matched' })
    else if (at + GRACE < (sent ? sent[0] : end)) lines.push({ ...line, at, verdict: 'missing' })
    else if (sent) lines.push({ ...line, at: sent[1], verdict: 'extra' })
  }
  for (const t of trades) {
    // The ledger keeps the exit price time. The signal came one to two ticks earlier, or before the entry was filled.
    const from = t.exitAt <= t.entryAt + TICK ? t.signalAt : t.exitAt - 2 * TICK
    checkExit(t, t.reason === 'signal' ? [from, t.exitAt - TICK] : null, t.exitAt - 2 * TICK)
  }
  if (live) checkExit(live, live.exitSignalAt ? [live.exitSignalAt, live.exitSignalAt] : null, until)
  return lines.sort((a, b) => a.at - b.at)
}

/** Stops based on ATR can differ by a hair when a data source revises a candle. */
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(2, b * 0.02)
