/**
 * Reads strategy rules written in Tradora's rule format and tells on which candles they give a signal.
 * Covers the common part of the format: RSI, EMA, SMA, candle prices and N-candle highs and lows. Anything else is
 * refused with a reason, never skipped: a rule that is silently ignored would make every check worthless.
 */
import type { Claim } from './claim.ts'
import type { Candle } from './market.ts'
import type { Side, Terms } from './types.ts'

export type Operand =
  | { type: 'INDICATOR'; name: 'RSI' | 'EMA' | 'SMA'; period: number }
  | { type: 'PRICE'; field: 'open' | 'high' | 'low' | 'close' }
  | { type: 'STRUCTURE_SIGNAL'; name: 'highest_high' | 'lowest_low'; period: number }
  | { type: 'CONSTANT'; value: number }

export type Operator =
  | 'less_than'
  | 'greater_than'
  | 'less_than_or_equal'
  | 'greater_than_or_equal'
  | 'crosses_above'
  | 'crosses_below'

export interface Condition {
  left_operand: Operand
  operator: Operator
  right_operand: Operand
}

export interface Rules {
  side: Side
  entry_logic: 'AND' | 'OR'
  entry_conditions: Condition[]
  exit_conditions: Condition[]
  stop_loss: { type: 'percent' | 'atr'; value: number }
  take_profit: { type: 'percent' | 'rr_ratio'; value: number }
}

export interface Strategy {
  market: string
  timeframe: string
  /** Where the candles come from, so that anyone can fetch the same ones. */
  candles: 'hyperliquid'
  description: string
  rules: Rules
  /** Optional: the backtest the owner had seen when sealing. */
  backtest?: Claim
}

export type StopRange = Pick<Terms, 'minStopBps' | 'maxStopBps'>

export interface EntrySignal {
  side: Side
  stopBps: number
  targetBps: number
}

const OPERATORS: Operator[] = [
  'less_than', 'greater_than', 'less_than_or_equal', 'greater_than_or_equal', 'crosses_above', 'crosses_below',
]

/** Longest period of an indicator. Longer ones need more candles than the public source keeps. */
const MAX_PERIOD = 200

/** Fields that are not known here. A trailing stop or a filter that is silently ignored would show a strategy that was never run. */
export function unknownFields(value: unknown, known: string[]): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
  return Object.keys(value).filter((key) => !known.includes(key)).map((key) => `field ${key}`)
}

/** Lists everything in the rules this module cannot run. Empty means it can run them all. */
export function unsupported(rules: Rules): string[] {
  const problems = unknownFields(rules, ['side', 'entry_logic', 'entry_conditions', 'exit_conditions', 'stop_loss', 'take_profit'])
  problems.push(...unknownFields(rules.stop_loss, ['type', 'value']), ...unknownFields(rules.take_profit, ['type', 'value']))
  if (!Array.isArray(rules.entry_conditions) || !Array.isArray(rules.exit_conditions ?? [])) return [...problems, 'conditions']
  if (rules.side !== 'long' && rules.side !== 'short') problems.push(`side ${rules.side}`)
  if (rules.entry_logic !== 'AND' && rules.entry_logic !== 'OR') problems.push(`entry_logic ${rules.entry_logic}`)
  if (!rules.entry_conditions.length) problems.push('no entry condition')
  for (const c of [...rules.entry_conditions, ...(rules.exit_conditions ?? [])]) {
    problems.push(...unknownFields(c, ['left_operand', 'operator', 'right_operand']))
    if (!OPERATORS.includes(c?.operator)) problems.push(`operator ${c?.operator}`)
    for (const o of [c?.left_operand, c?.right_operand]) if (!knownOperand(o)) problems.push(`operand ${JSON.stringify(o)}`)
  }
  if (!['percent', 'atr'].includes(rules.stop_loss?.type) || !positive(rules.stop_loss.value)) problems.push('stop_loss')
  if (!['percent', 'rr_ratio'].includes(rules.take_profit?.type) || !positive(rules.take_profit.value)) problems.push('take_profit')
  return problems
}

const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0

function knownOperand(o: Operand): boolean {
  const has = o?.type === 'CONSTANT' ? ['type', 'value'] : o?.type === 'PRICE' ? ['type', 'field'] : ['type', 'name', 'period']
  if (unknownFields(o, has).length) return false
  const period = (o as { period?: number })?.period
  const goodPeriod = Number.isInteger(period) && period! > 0 && period! <= MAX_PERIOD
  switch (o?.type) {
    case 'INDICATOR':
      return ['RSI', 'EMA', 'SMA'].includes(o.name) && goodPeriod
    case 'STRUCTURE_SIGNAL':
      return ['highest_high', 'lowest_low'].includes(o.name) && goodPeriod
    case 'PRICE':
      return ['open', 'high', 'low', 'close'].includes(o.field)
    case 'CONSTANT':
      return Number.isFinite(o.value)
    default:
      return false
  }
}

/**
 * Candles needed before the first one that can be judged. RSI, EMA and ATR remember every older candle a little: after
 * this many, the part that is missing no longer matters.
 */
export function settle(rules: Rules): number {
  const need = (o: Operand) => {
    if (o.type === 'CONSTANT' || o.type === 'PRICE') return 0
    return o.period * (o.name === 'RSI' ? 10 : o.name === 'EMA' ? 5 : 1)
  }
  const each = [...rules.entry_conditions, ...(rules.exit_conditions ?? [])].map(
    (c) => Math.max(need(c.left_operand), need(c.right_operand)) + (c.operator.startsWith('crosses') ? 1 : 0),
  )
  return Math.max(rules.stop_loss.type === 'atr' ? 140 : 0, ...each)
}

/** Candles to fetch before the first one of interest. */
export const history = (rules: Rules) => Math.max(500, settle(rules)) + 1

/** For every candle: does the entry (or exit) condition hold at its close? Uses that candle and older ones only. */
export function conditionSeries(rules: Rules, candles: Candle[], which: 'entry' | 'exit'): boolean[] {
  const problems = unsupported(rules)
  if (problems.length) throw new Error(`Unsupported rules: ${problems.join('; ')}`)
  const conditions = which === 'entry' ? rules.entry_conditions : rules.exit_conditions ?? []
  if (!conditions.length) return candles.map(() => false)
  const each = conditions.map((c) => evaluate(c, candles))
  // Exit conditions are alternatives: any of them closes the trade.
  const all = which === 'entry' && rules.entry_logic === 'AND'
  return candles.map((_, i) => (all ? each.every((s) => s[i]) : each.some((s) => s[i])))
}

/** The registry accepts targets up to 90%. */
const MAX_TARGET = 9_000

/** Stop and target distance in basis points for a signal at candle `i`, or null when it does not fit the registered terms. */
export function entryAt(rules: Rules, candles: Candle[], i: number, terms: StopRange): EntrySignal | null {
  const close = candles[i].close
  const stop = rules.stop_loss.type === 'percent'
    ? rules.stop_loss.value * 100
    : (atr(candles, 14)[i] * rules.stop_loss.value * 10_000) / close
  const target = rules.take_profit.type === 'percent' ? rules.take_profit.value * 100 : stop * rules.take_profit.value
  const signal = { side: rules.side, stopBps: Math.round(stop), targetBps: Math.round(target) }
  const fits = signal.stopBps >= terms.minStopBps && signal.stopBps <= terms.maxStopBps && signal.targetBps <= MAX_TARGET
  return fits ? signal : null
}

function evaluate(c: Condition, candles: Candle[]): boolean[] {
  const a = operand(c.left_operand, candles)
  const b = operand(c.right_operand, candles)
  // A breakout compares both closes with the same level, a line cross compares each close with its own candle.
  const sameLevel = c.right_operand.type === 'STRUCTURE_SIGNAL'
  return candles.map((_, i) => {
    if (Number.isNaN(a[i]) || Number.isNaN(b[i])) return false
    const before = sameLevel ? b[i] : b[i - 1]
    switch (c.operator) {
      case 'less_than': return a[i] < b[i]
      case 'greater_than': return a[i] > b[i]
      case 'less_than_or_equal': return a[i] <= b[i]
      case 'greater_than_or_equal': return a[i] >= b[i]
      case 'crosses_above': return i > 0 && a[i - 1] <= before && a[i] > b[i]
      case 'crosses_below': return i > 0 && a[i - 1] >= before && a[i] < b[i]
    }
  })
}

function operand(o: Operand, candles: Candle[]): number[] {
  const close = candles.map((c) => c.close)
  switch (o.type) {
    case 'CONSTANT':
      return candles.map(() => o.value)
    case 'PRICE':
      return candles.map((c) => c[o.field])
    case 'STRUCTURE_SIGNAL':
      return candles.map((_, i) => {
        if (i < o.period) return NaN
        const before = candles.slice(i - o.period, i)
        return o.name === 'highest_high' ? Math.max(...before.map((c) => c.high)) : Math.min(...before.map((c) => c.low))
      })
    case 'INDICATOR':
      return o.name === 'RSI' ? rsi(close, o.period) : o.name === 'EMA' ? ema(close, o.period) : sma(close, o.period)
  }
}

export function sma(x: number[], period: number): number[] {
  return x.map((_, i) => (i + 1 < period ? NaN : x.slice(i + 1 - period, i + 1).reduce((a, b) => a + b, 0) / period))
}

export function ema(x: number[], period: number): number[] {
  return smooth(x, 2 / (period + 1), 1)
}

export function rsi(close: number[], period: number): number[] {
  const change = close.map((v, i) => (i ? v - close[i - 1] : NaN))
  const gain = smooth(change.map((d) => (d < 0 ? 0 : d)), 1 / period, period)
  const loss = smooth(change.map((d) => (d > 0 ? 0 : -d)), 1 / period, period)
  return gain.map((g, i) => (Number.isNaN(g) ? NaN : loss[i] === 0 ? 100 : 100 - 100 / (1 + g / loss[i])))
}

export function atr(candles: Candle[], period: number): number[] {
  const range = candles.map((c, i) => {
    const prev = i ? candles[i - 1].close : c.close
    return Math.max(c.high - c.low, Math.abs(c.high - prev), Math.abs(c.low - prev))
  })
  return smooth(range, 1 / period, period)
}

/** Exponential smoothing that starts at the first value. The first `min - 1` results are left empty. */
function smooth(x: number[], alpha: number, min: number): number[] {
  let value = NaN
  let seen = 0
  return x.map((v) => {
    if (Number.isNaN(v)) return NaN
    value = seen === 0 ? v : alpha * v + (1 - alpha) * value
    seen += 1
    return seen < min ? NaN : value
  })
}

/** Widest registered stop divided by the tightest one, as the contract limits it. */
const MAX_STOP_RATIO = 5

/** Stop range to register: exact for percent stops, room on both sides of today's value for ATR stops. */
export function stopRange(rules: Rules, candles: Candle[]): StopRange {
  if (rules.stop_loss.type === 'percent') {
    const stop = Math.round(rules.stop_loss.value * 100)
    return { minStopBps: stop, maxStopBps: stop }
  }
  const last = candles.length - 1
  const today = (atr(candles, 14)[last] * rules.stop_loss.value * 10_000) / candles[last].close
  const minStopBps = Math.max(20, Math.round(today / Math.sqrt(MAX_STOP_RATIO)))
  return { minStopBps, maxStopBps: Math.min(5_000, minStopBps * MAX_STOP_RATIO) }
}
