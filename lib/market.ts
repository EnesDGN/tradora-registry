export interface Candle {
  /** Open time, unix seconds. */
  time: number
  open: number
  high: number
  low: number
  close: number
}

export const TIMEFRAMES: { [name: string]: number } = { '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 }

/** Public candles from Hyperliquid, oldest first, finished candles only. It keeps the newest 5000 of each timeframe. */
export async function fetchCandles(market: string, timeframe: string, from: number, to = Date.now() / 1000): Promise<Candle[]> {
  const step = TIMEFRAMES[timeframe]
  if (!step) throw new Error(`Unknown timeframe ${timeframe}`)
  const response = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: { coin: market, interval: timeframe, startTime: Math.floor(from) * 1000, endTime: Math.floor(to) * 1000 },
    }),
  })
  if (!response.ok) throw new Error(`Candles are not available right now (${response.status})`)
  const rows = (await response.json()) as { t: number; o: string; h: string; l: string; c: string }[]
  return rows
    .map((k) => ({ time: k.t / 1000, open: +k.o, high: +k.h, low: +k.l, close: +k.c }))
    .filter((c) => c.time + step <= to)
    .sort((a, b) => a.time - b.time)
}
