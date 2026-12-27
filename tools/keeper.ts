/**
 * Checks waiting oracle prices for every running record, whoever owns it, and keeps the contract code paid for.
 *   KEEPER_SECRET=S... node tools/keeper.ts [--watch]
 */
import { keep } from '../lib/keep.ts'
import type { Record } from '../lib/types.ts'
import { reason, registryFromEnv, rounds, stamp, watchdog } from './env.ts'

const registry = registryFromEnv('KEEPER_SECRET')
const watch = process.argv.includes('--watch')

/** Costs next to nothing while the rent is still paid, so once a week is plenty. */
const RENEW_EVERY = 7 * 86_400_000
let renewed = 0

async function check(record: Record) {
  const done = await keep(registry, record)
  if (done) console.log(stamp(), `record ${done.id}`, done.finished ? 'finished' : done.closed ? 'trade closed' : `${done.waiting} prices waiting`, done.hash)
}

const progress = watchdog(45)
do {
  if (Date.now() - renewed > RENEW_EVERY) {
    await rounds(['renew'], async () => { await registry.renew(); renewed = Date.now() }, (_, error) => console.error(stamp(), `renew: ${reason(error)}`))
  }
  let records: Record[] = []
  await rounds(['records'], async () => { records = await registry.allRecords() }, (_, error) => console.error(stamp(), `records: ${reason(error)}`))
  await rounds(records, check, (record, error) => console.error(stamp(), `record ${record.id}: ${reason(error)}`))
  progress()
  if (watch) await new Promise((next) => setTimeout(next, 10 * 60_000))
} while (watch)
