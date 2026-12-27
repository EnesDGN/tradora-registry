/**
 * Sends the signals of registered strategies. It plays the part of the operator: on every finished candle it runs the
 * rules and opens or closes trades in the registry. Stops, targets and prices are the contract's job, not its own.
 *   OPERATOR_SECRET=S... node tools/runner.ts <folder with rules files named <record id>.json> [--watch]
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { keep } from '../lib/keep.ts'
import { fetchCandles, TIMEFRAMES } from '../lib/market.ts'
import { parseRulesFile, readStrategy, rulesHash } from '../lib/rulesfile.ts'
import { conditionSeries, entryAt } from '../lib/rules.ts'
import { reason, registryFromEnv, retry, stamp } from './env.ts'

const [folder] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (!folder) throw new Error('Give the folder that holds the rules files')
const registry = registryFromEnv('OPERATOR_SECRET')
const watch = process.argv.includes('--watch')
/** Candles read before the newest one, so that slow indicators settle. */
const WARMUP = 500
/** A signal is only sent this soon after its candle closed, in seconds. Late signals are dropped, not backdated. */
const FRESH = 540

async function step(id: number, path: string) {
  const file = parseRulesFile(readFileSync(path, 'utf8'))
  const record = await registry.record(id)
  if (record.status !== 'running') return
  if ((await rulesHash(file)) !== record.terms.rulesHash) throw new Error('The rules file does not match the registered hash')
  const strategy = readStrategy(file.text)

  await keep(registry, record)
  const now = Math.floor(Date.now() / 1000)
  const seconds = TIMEFRAMES[strategy.timeframe]
  const closedAt = now - (now % seconds)
  // Between two closes there is nothing to decide, so no candles are asked for.
  if (now - closedAt > FRESH || closedAt < record.registeredAt) return
  const candles = await fetchCandles(strategy.market, strategy.timeframe, now - WARMUP * seconds, now)
  const last = candles.length - 1
  if (last < 0 || candles[last].time + seconds !== closedAt) throw new Error('The candle that just closed is not out yet')

  const position = await registry.position(id)
  if (position) {
    if (position.exitSignalAt === 0 && position.signalAt < closedAt && conditionSeries(strategy.rules, candles, 'exit')[last]) {
      const { hash } = await registry.close(id)
      console.log(stamp(), `record ${id}: exit signal`, hash)
    }
    return
  }
  if (now < record.terms.endsAt && conditionSeries(strategy.rules, candles, 'entry')[last]) {
    const signal = entryAt(strategy.rules, candles, last, record.terms)
    if (!signal) return console.log(stamp(), `record ${id}: signal skipped, its stop or target is outside the registered terms`)
    const { result, hash } = await registry.open(id, signal.side, signal.stopBps, signal.targetBps)
    console.log(stamp(), `record ${id}: ${signal.side} signal, trade ${result}, stop ${signal.stopBps} bps, target ${signal.targetBps} bps`, hash)
  }
}

do {
  for (const name of readdirSync(folder).filter((n) => /^\d+\.json$/.test(n))) {
    const id = Number(name.replace('.json', ''))
    await retry(() => step(id, join(folder, name))).catch((error) => console.error(stamp(), `record ${id}: ${reason(error)}`))
  }
  // Wakes up shortly after every five-minute mark: that is when candles and oracle prices change.
  if (watch) await new Promise((next) => setTimeout(next, 300_000 - (Date.now() % 300_000) + 20_000))
} while (watch)
