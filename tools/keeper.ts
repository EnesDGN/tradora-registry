/**
 * Checks waiting oracle prices for every running record, whoever owns it, and keeps the contract code paid for.
 *   KEEPER_SECRET=S... node tools/keeper.ts [--watch]
 */
import { keep } from '../lib/keep.ts'
import { reason, registryFromEnv, retry, stamp } from './env.ts'

const registry = registryFromEnv('KEEPER_SECRET')
const watch = process.argv.includes('--watch')

/** Costs next to nothing while the rent is still paid, so once a week is plenty. */
const RENEW_EVERY = 7 * 86_400_000
let renewed = 0

do {
  if (Date.now() - renewed > RENEW_EVERY) {
    await registry.renew().then(() => (renewed = Date.now()), (error) => console.error(stamp(), `renew: ${reason(error)}`))
  }
  // A network error must not end a keeper that is left running for days.
  const records = await retry(() => registry.allRecords()).catch((error) => {
    if (!watch) throw error
    console.error(stamp(), reason(error))
    return []
  })
  for (const record of records) {
    try {
      const done = await retry(() => keep(registry, record))
      if (done) console.log(stamp(), `record ${done.id}`, done.finished ? 'finished' : done.closed ? 'trade closed' : `${done.waiting} prices waiting`, done.hash)
    } catch (error) {
      console.error(stamp(), `record ${record.id}: ${reason(error)}`)
    }
  }
  if (watch) await new Promise((next) => setTimeout(next, 10 * 60_000))
} while (watch)
