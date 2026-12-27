import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fetchCandles, TIMEFRAMES } from '../lib/market.ts'
import type { Registry } from '../lib/registry.ts'
import { entryAt, stopRange, type Strategy } from '../lib/rules.ts'
import { makeRulesFile, parseRulesFile, rulesHash, type RulesFile } from '../lib/rulesfile.ts'

export interface SealOptions {
  operator?: string
  days: number
  /** Longest holding time of a trade, in seconds. */
  maxHold: number
  costBps: number
  /** Private note kept in the file next to the rules. It is not sealed and never leaves this machine. */
  ref?: { [key: string]: string }
}

/** What the contract accepts, in basis points. */
const LIMITS = { minStopBps: 20, maxStopBps: 5_000 }

/** With today's prices no trade of this strategy would be accepted, so its record would stay empty. */
export class StopRange extends Error {
  constructor() {
    super('The stop must be between 0.2% and 50% of the price, the target at most 90%')
  }
}

export type KeptFile = RulesFile & { ref?: { [key: string]: string } }

/** Seals a strategy and leaves its rules file as <folder>/<record id>.json, where the runner finds it. */
export async function seal(registry: Registry, strategy: Strategy, folder: string, options: SealOptions) {
  const file: KeptFile = { ...makeRulesFile(strategy), ref: options.ref }
  const candles = await fetchCandles(strategy.market, strategy.timeframe, Date.now() / 1000 - 200 * TIMEFRAMES[strategy.timeframe])
  if (!entryAt(strategy.rules, candles, candles.length - 1, LIMITS)) throw new StopRange()
  mkdirSync(folder, { recursive: true })
  // Saved before sealing: a sealed hash without its file would be worthless.
  const pending = join(folder, `pending-${Date.now()}.json`)
  writeFileSync(pending, JSON.stringify(file, null, 2), { mode: 0o600 })
  const { result: id, hash } = await registry.register(options.operator ?? registry.signer!.address, {
    rulesHash: await rulesHash(file),
    asset: strategy.market,
    costBps: options.costBps,
    ...stopRange(strategy.rules, candles),
    maxHold: options.maxHold,
    endsAt: Math.floor(Date.now() / 1000) + options.days * 86_400,
  })
  renameSync(pending, join(folder, `${id}.json`))
  return { id, hash, file }
}

export const readKept = (path: string) => parseRulesFile(readFileSync(path, 'utf8')) as KeptFile

/**
 * A connection can break after the ledger took a registration. Its file is then still called pending. This gives such a
 * file the number of the record that carries its hash.
 */
export async function adopt(folder: string, records: { id: number; terms: { rulesHash: string } }[]) {
  for (const name of readdirSync(folder).filter((n) => /^pending-\d+\.json$/.test(n))) {
    const hash = await rulesHash(readKept(join(folder, name)))
    const found = records.find((r) => r.terms.rulesHash === hash)
    if (found) renameSync(join(folder, name), join(folder, `${found.id}.json`))
  }
}
