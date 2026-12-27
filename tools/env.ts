import { contract, Keypair } from '@stellar/stellar-sdk'
import { TESTNET } from '../lib/config.ts'
import { Registry } from '../lib/registry.ts'

/** Registry client that signs with a secret from the environment. The secret is never printed. */
export function registryFromEnv(variable: string): Registry {
  const secret = process.env[variable]
  if (!secret) {
    console.error(`Set ${variable} to a testnet secret key (S...). See README, "Run your own keeper".`)
    process.exit(1)
  }
  const keypair = Keypair.fromSecret(secret)
  const { signTransaction } = contract.basicNodeSigner(keypair, TESTNET.passphrase)
  return new Registry(TESTNET, { address: keypair.publicKey(), signTransaction })
}

export const stamp = (seconds = Date.now() / 1000) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z').slice(0, 19) + 'Z'
export const signed = (r: number) => `${r >= 0 ? '+' : ''}${r.toFixed(2)}R`
export const reason = (error: unknown) => String((error as Error)?.message ?? error).split('\n')[0].slice(0, 200)

/** Longest time for one record. A connection that dies silently must not hold up the others. */
const LIMIT = 100_000

const within = <T>(work: Promise<T>, ms: number) => {
  let timer: NodeJS.Timeout
  const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`No answer within ${ms / 1000} s`)), ms)))
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/**
 * Runs `work` for every item, one after another. What fails is tried again after the others had their turn, because a
 * round that is skipped can lose a signal for good. Every failure is reported. `work` has to read the ledger afresh, so
 * that nothing is sent twice.
 */
export async function rounds<T>(items: T[], work: (item: T) => Promise<unknown>, failed: (item: T, error: unknown) => void, times = 4, pause = 8000) {
  let left = items
  for (let round = 1; left.length && round <= times; round++) {
    if (round > 1) await new Promise((next) => setTimeout(next, pause))
    const again: T[] = []
    for (const item of left) {
      try {
        await within(work(item), LIMIT)
      } catch (error) {
        failed(item, error)
        again.push(item)
      }
    }
    left = again
  }
}

/** Ends a process that makes no progress, so that the service manager starts a fresh one. Call the result after every pass. */
export function watchdog(minutes: number): () => void {
  let last = Date.now()
  setInterval(() => {
    if (Date.now() - last < minutes * 60_000) return
    console.error(stamp(), `No progress for ${minutes} minutes, giving up`)
    process.exit(1)
  }, 30_000).unref()
  return () => (last = Date.now())
}
