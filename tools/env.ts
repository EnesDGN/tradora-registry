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

/**
 * Tries again when the network is busy for a moment. A round that is skipped can lose a signal for good, and the record
 * would then show a gap that is not the strategy's fault. `run` has to read the ledger afresh, so that nothing is sent twice.
 */
export async function retry<T>(run: () => Promise<T>, times = 4, pause = 8000): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (attempt === times) throw error
      await new Promise((next) => setTimeout(next, pause))
    }
  }
}
