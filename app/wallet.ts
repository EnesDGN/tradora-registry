import { contract, Keypair, rpc } from '@stellar/stellar-sdk'
import { TESTNET } from '../lib/config.ts'
import { Registry } from '../lib/registry.ts'

/** Testnet only. The key stays in this browser and controls coins without value. */
const KEY = 'tradora-registry-testnet-wallet'

export const walletAddress = (): string | null => {
  const secret = localStorage.getItem(KEY)
  return secret ? Keypair.fromSecret(secret).publicKey() : null
}

/** The key as a file, for a backup or for `tools/runner.ts`. */
export const walletFile = () => JSON.stringify({ network: TESTNET.name, address: walletAddress(), secret: localStorage.getItem(KEY) }, null, 2)

/** Registry client that signs with the browser wallet. Makes and funds the wallet on first use. */
export async function signedRegistry(): Promise<Registry> {
  let secret = localStorage.getItem(KEY)
  if (!secret) {
    const fresh = Keypair.random()
    await new rpc.Server(TESTNET.rpcUrl).fundAddress(fresh.publicKey())
    secret = fresh.secret()
    localStorage.setItem(KEY, secret)
  }
  const keypair = Keypair.fromSecret(secret)
  const { signTransaction } = contract.basicNodeSigner(keypair, TESTNET.passphrase)
  return new Registry(TESTNET, { address: keypair.publicKey(), signTransaction })
}
