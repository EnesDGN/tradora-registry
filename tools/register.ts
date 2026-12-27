/**
 * Registers a strategy and writes its rules file as <folder>/<record id>.json, ready for the runner.
 *   OWNER_SECRET=S... node tools/register.ts <strategy.json> <folder> [--operator G...] [--days 30] [--hold-hours 48] [--publish]
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { readStrategy } from '../lib/rulesfile.ts'
import { registryFromEnv } from './env.ts'
import { seal } from './seal.ts'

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
const strategy = readStrategy(readFileSync(source, 'utf8'))
const { id, hash, file } = await seal(registry, strategy, folder, {
  operator: values.operator,
  days: Number(values.days),
  maxHold: Number(values['hold-hours']) * 3600,
  costBps: Number(values['cost-bps']),
})
console.log(`Record ${id}: ${strategy.description}\n${hash}`)
if (values.publish) console.log('Rules published', (await registry.reveal(id, file.salt, file.text)).hash)
