/**
 * Pays the storage rent of the contract code for about 150 days. Anyone can run it, every few months is enough.
 *   KEEPER_SECRET=S... node tools/renew.ts
 */
import { registryFromEnv } from './env.ts'

const { hash } = await registryFromEnv('KEEPER_SECRET').renew()
console.log(`Contract code renewed: ${hash}`)
