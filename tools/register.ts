/**
 * Registers a strategy and writes its rules file as <folder>/<record id>.json, ready for the runner.
 *   OWNER_SECRET=S... node tools/register.ts <strategy.json> <folder> [--operator G...] [--days 30] [--hold-hours 48] [--publish]
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { fetchCandles, TIMEFRAMES } from '../lib/market.ts'
import { makeRulesFile, rulesHash } from '../lib/rulesfile.ts'
import { stopRange, type Strategy } from '../lib/rules.ts'
import { registryFromEnv } from './env.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    operator: { type: 'string' },
    days: { type: 'string', default: '30' },
    'hold-hours': { type: 'string', default: '48' },
    'cost-bps': { type: 'string', default: '10' },
    publish: { type: 'boolean', default: false },
  },
})
const [source, folder] = positionals
if (!source || !folder) throw new Error('Give a strategy file and a folder for the rules file')

const registry = registryFromEnv('OWNER_SECRET')
const strategy = JSON.parse(readFileSync(source, 'utf8')) as Strategy
const file = makeRulesFile(strategy)
const candles = await fetchCandles(strategy.market, strategy.timeframe, Date.now() / 1000 - 200 * TIMEFRAMES[strategy.timeframe])
mkdirSync(folder, { recursive: true })
// Saved before sealing: a sealed hash without its file would be worthless.
const pending = join(folder, `pending-${Date.now()}.json`)
writeFileSync(pending, JSON.stringify(file, null, 2))

const { result: id, hash } = await registry.register(values.operator ?? registry.signer!.address, {
  rulesHash: await rulesHash(file),
  asset: strategy.market,
  costBps: Number(values['cost-bps']),
  ...stopRange(strategy.rules, candles),
  maxHold: Number(values['hold-hours']) * 3600,
  endsAt: Math.floor(Date.now() / 1000) + Number(values.days) * 86_400,
})
renameSync(pending, join(folder, `${id}.json`))
console.log(`Record ${id}: ${strategy.description}\n${hash}`)
if (values.publish) console.log('Rules published', (await registry.reveal(id, file.salt, file.text)).hash)
