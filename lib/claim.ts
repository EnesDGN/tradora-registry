import { unknownFields } from './rules.ts'
import type { Score } from './types.ts'

/**
 * What the owner says the rules had done in a backtest, sealed together with the rules. The contract cannot check it.
 * Its worth is the order: it was written down before the live results, so nobody can improve it afterwards.
 */
export interface Claim {
  /** First and last price of the backtest, unix seconds. */
  from: number
  to: number
  trades: number
  wins: number
  /** Costs included. */
  net_r: number
  max_drawdown_r: number
  /** Cost of a whole trade in basis points of its size. */
  cost_bps: number
}

const FIELDS: (keyof Claim)[] = ['from', 'to', 'trades', 'wins', 'net_r', 'max_drawdown_r', 'cost_bps']

/** Lists everything that is wrong with a claim that may come from a stranger. */
export function claimProblems(claim: unknown): string[] {
  if (typeof claim !== 'object' || claim === null || Array.isArray(claim)) return ['backtest']
  const c = claim as Claim
  const problems = [...unknownFields(c, FIELDS), ...FIELDS.filter((f) => !Number.isFinite(c[f])).map((f) => `backtest ${f}`)]
  if (problems.length) return problems
  if (!Number.isInteger(c.trades) || c.trades < 1) problems.push('backtest trades')
  if (!Number.isInteger(c.wins) || c.wins < 0 || c.wins > c.trades) problems.push('backtest wins')
  if (c.from >= c.to) problems.push('backtest period')
  if (c.max_drawdown_r < 0) problems.push('backtest max_drawdown_r')
  if (c.cost_bps < 0) problems.push('backtest cost_bps')
  return problems
}

/** Numbers that can stand next to each other although one period is much longer than the other. */
export interface Performance {
  days: number
  trades: number
  /** Null without trades. */
  winRate: number | null
  averageR: number | null
  maxDrawdownR: number | null
}

export const claimed = (c: Claim): Performance => ({
  days: (c.to - c.from) / 86_400,
  trades: c.trades,
  winRate: c.wins / c.trades,
  averageR: c.net_r / c.trades,
  maxDrawdownR: c.max_drawdown_r,
})

export const achieved = (score: Score, registeredAt: number, until: number): Performance => ({
  days: Math.max(0, until - registeredAt) / 86_400,
  trades: score.trades,
  winRate: score.trades ? score.wins / score.trades : null,
  averageR: score.trades ? score.netR / score.trades : null,
  maxDrawdownR: score.trades ? score.maxDrawdownR : null,
})
