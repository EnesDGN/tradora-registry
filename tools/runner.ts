/**
 * Sends the signals of registered strategies. It plays the part of the operator: on every finished candle it runs the
 * rules and opens or closes trades in the registry. Stops, targets and prices are the contract's job, not its own.
 *   OPERATOR_SECRET=S... node tools/runner.ts <folder with rules files named <record id>.json> [more folders] [--watch]
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SEND_WITHIN } from '../lib/check.ts'
import { keep } from '../lib/keep.ts'
import { fetchCandles, TIMEFRAMES } from '../lib/market.ts'
import { parseRulesFile, readStrategy, rulesHash } from '../lib/rulesfile.ts'
import { conditionSeries, entryAt, history } from '../lib/rules.ts'
import { reason, registryFromEnv, rounds, stamp, watchdog } from './env.ts'

const folders = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (!folders.length) throw new Error('Give the folder that holds the rules files')
const registry = registryFromEnv('OPERATOR_SECRET')
const watch = process.argv.includes('--watch')
/** Close of the newest candle each record was judged on. */
const judged = new Map<number, number>()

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
  if (closedAt === judged.get(id) || closedAt < record.registeredAt) return
  // A late signal is dropped, not backdated.
  if (now - closedAt > SEND_WITHIN) return
  const before = judged.get(id)
  if (before && closedAt > before + seconds) console.error(stamp(), `record ${id}: nobody looked at the candles that closed after ${stamp(before)} and before ${stamp(closedAt)}`)
  const candles = await fetchCandles(strategy.market, strategy.timeframe, now - history(strategy.rules) * seconds, now)
  const last = candles.length - 1
  if (last < 0 || candles[last].time + seconds !== closedAt) throw new Error('The candle that just closed is not out yet')

  const position = await registry.position(id)
  if (position) {
    if (position.exitSignalAt === 0 && position.signalAt < closedAt && conditionSeries(strategy.rules, candles, 'exit')[last]) {
      const { hash } = await registry.close(id)
      console.log(stamp(), `record ${id}: exit signal`, hash)
    }
  } else if (now < record.terms.endsAt && conditionSeries(strategy.rules, candles, 'entry')[last]) {
    const signal = entryAt(strategy.rules, candles, last, record.terms)
    if (!signal) console.log(stamp(), `record ${id}: signal skipped, its stop or target is outside the registered terms`)
    else {
      const { result, hash } = await registry.open(id, signal.side, signal.stopBps, signal.targetBps)
      console.log(stamp(), `record ${id}: ${signal.side} signal, trade ${result}, stop ${signal.stopBps} bps, target ${signal.targetBps} bps`, hash)
    }
  }
  judged.set(id, closedAt)
}

const progress = watchdog(20)
do {
  const files = folders.flatMap((folder) =>
    readdirSync(folder).flatMap((name) => (/^\d+\.json$/.test(name) ? { id: parseInt(name), path: join(folder, name) } : [])))
  await rounds(files, ({ id, path }) => step(id, path), ({ id }, error) => console.error(stamp(), `record ${id}: ${reason(error)}`))
  progress()
  // Wakes up shortly after every five-minute mark: that is when candles and oracle prices change.
  if (watch) await new Promise((next) => setTimeout(next, 300_000 - (Date.now() % 300_000) + 20_000))
} while (watch)
