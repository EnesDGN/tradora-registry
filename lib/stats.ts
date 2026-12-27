import type { Trade } from './types.ts'

/** Fewer trades than this say little about a strategy. */
export const SMALL_SAMPLE = 30

export interface AverageRange {
  average: number
  low: number
  high: number
}

/**
 * Average result with the range that covers 95 % of resampled histories. A range that includes zero means the
 * trades so far do not separate the strategy from luck. Uses a fixed seed: everyone sees the same numbers.
 */
export function averageRange(trades: Pick<Trade, 'r'>[], rounds = 2_000): AverageRange | null {
  const n = trades.length
  if (n < 2) return null
  let state = 0x2545f491
  const random = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 2 ** 32
  }
  const means = Array.from({ length: rounds }, () => {
    let sum = 0
    for (let i = 0; i < n; i++) sum += trades[Math.floor(random() * n)].r
    return sum / n
  }).sort((a, b) => a - b)
  return {
    average: trades.reduce((sum, t) => sum + t.r, 0) / n,
    low: means[Math.floor(rounds * 0.025)],
    high: means[Math.ceil(rounds * 0.975) - 1],
  }
}
