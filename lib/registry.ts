import { Account, Contract, contract, nativeToScVal, Networks, rpc, scValToNative, TransactionBuilder, xdr } from '@stellar/stellar-sdk'
import { PRICE_DECIMALS, TESTNET, type Network } from './config.ts'
import { SPEC } from './spec.ts'
import type { ExitReason, Phase, Position, Profile, Record, Side, Status, Terms, Trade } from './types.ts'

const SIDES: Side[] = ['long', 'short']
const PHASES: Phase[] = ['opening', 'open', 'closing']
const REASONS: ExitReason[] = ['target', 'stop', 'signal', 'time', 'unverified']
const STATUSES: Status[] = ['running', 'completed', 'stopped_early']

const ONE_R = 10_000
const price = (v: bigint) => Number(v) / 10 ** PRICE_DECIMALS
const r = (v: bigint) => Number(v) / ONE_R
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

export interface Signer {
  address: string
  signTransaction: contract.SignTransaction
}

/** The generated client has no static types, so every raw value is converted once, here. */
type Raw = any

/** Reads need no account. Writes need a signer. */
export class Registry {
  readonly network: Network
  readonly signer?: Signer
  private readonly client: Raw

  constructor(network: Network = TESTNET, signer?: Signer) {
    this.network = network
    this.signer = signer
    this.client = new contract.Client(new contract.Spec(SPEC), {
      contractId: network.registry,
      networkPassphrase: network.passphrase,
      rpcUrl: network.rpcUrl,
      publicKey: signer?.address,
      signTransaction: signer?.signTransaction,
    })
  }

  private async read(method: string, args?: object): Promise<Raw> {
    const tx = args ? await this.client[method](args) : await this.client[method]()
    return unwrap(tx.result)
  }

  /** Signs and sends. Returns the contract's answer and the transaction hash. */
  private async write<T>(method: string, args: object): Promise<{ result: T; hash: string }> {
    if (!this.signer) throw new Error('A signer is needed to write to the registry')
    // Valid for a minute: a signal that lands later would no longer belong to its candle.
    const tx = await this.client[method](args, { timeoutInSeconds: 60 })
    unwrap(tx.result)
    // Forced, because the SDK takes a call that only extends a lifetime for a read.
    const sent = await tx.signAndSend({ force: true })
    landed(sent.getTransactionResponse)
    return { result: unwrap(sent.result) as T, hash: sent.sendTransactionResponse?.hash ?? '' }
  }

  count = (): Promise<number> => this.read('count')

  async record(id: number): Promise<Record> {
    return toRecord(await this.read('record', { id }))
  }

  /** Every record, oldest first. */
  async allRecords(): Promise<Record[]> {
    const total = await this.count()
    const starts = Array.from({ length: Math.ceil(total / 20) }, (_, i) => i * 20 + 1)
    const pages = await Promise.all(starts.map((from) => this.read('records', { from, limit: 20 })))
    return pages.flat().map(toRecord)
  }

  async position(id: number): Promise<Position | null> {
    const p = await this.read('position', { id })
    if (!p) return null
    return {
      no: p.no,
      phase: PHASES[p.phase],
      side: SIDES[p.side],
      stopBps: p.stop_bps,
      targetBps: p.target_bps,
      signalAt: Number(p.signal_at),
      exitSignalAt: Number(p.exit_signal_at),
      entry: price(p.entry),
      entryAt: Number(p.entry_at),
      cursor: Number(p.cursor),
    }
  }

  /** Every closed trade of a record. `closed` is the trade count in its score. */
  async trades(id: number, closed: number): Promise<Trade[]> {
    const starts = Array.from({ length: Math.ceil(closed / 50) }, (_, i) => i * 50 + 1)
    const pages = await Promise.all(starts.map((from) => this.read('trades', { id, from, limit: 50 })))
    return pages.flat().map(toTrade)
  }

  async rules(id: number): Promise<{ salt: string; text: string } | null> {
    const found = await this.read('rules', { id })
    return found ? { salt: hex(found.salt), text: new TextDecoder().decode(found.text) } : null
  }

  async profile(owner: string): Promise<Profile> {
    const p = await this.read('profile', { owner })
    return { registered: p.registered, completed: p.completed, stoppedEarly: p.stopped_early }
  }

  /** Numbers of the records an address owns, oldest first. */
  recordsOf = (owner: string): Promise<number[]> => this.read('records_of', { owner })

  /** Newest oracle price of an asset, straight from the oracle the registry uses. */
  async oraclePrice(asset: string): Promise<{ price: number; at: number } | null> {
    const oracle: string = await this.read('oracle')
    const name = xdr.ScVal.scvVec([nativeToScVal('Other', { type: 'symbol' }), nativeToScVal(asset, { type: 'symbol' })])
    const reader = new Account(contract.NULL_ACCOUNT, '0')
    const tx = new TransactionBuilder(reader, { fee: '100', networkPassphrase: this.network.passphrase })
      .addOperation(new Contract(oracle).call('lastprice', name))
      .setTimeout(30)
      .build()
    const answer = await new rpc.Server(this.network.rpcUrl).simulateTransaction(tx)
    if (!rpc.Api.isSimulationSuccess(answer) || !answer.result) return null
    const found = scValToNative(answer.result.retval)
    return found ? { price: price(found.price), at: Number(found.timestamp) } : null
  }

  register(operator: string, terms: Terms) {
    return this.write<number>('register', {
      owner: this.signer?.address,
      operator,
      terms: {
        rules_hash: bytes(terms.rulesHash),
        asset: terms.asset,
        cost_bps: terms.costBps,
        min_stop_bps: terms.minStopBps,
        max_stop_bps: terms.maxStopBps,
        max_hold: BigInt(terms.maxHold),
        ends_at: BigInt(terms.endsAt),
      },
    })
  }

  open(id: number, side: Side, stopBps: number, targetBps: number) {
    return this.write<number>('open', { id, side: SIDES.indexOf(side), stop_bps: stopBps, target_bps: targetBps })
  }

  close = (id: number) => this.write<void>('close', { id })
  finish = (id: number) => this.write<number>('finish', { id })
  /** Pays the storage rent of the contract code. */
  renew = () => this.write<void>('renew', {})

  reveal(id: number, salt: string, text: string) {
    return this.write<void>('reveal', { id, salt: bytes(salt), rules: new TextEncoder().encode(text) })
  }

  /** Checks waiting oracle prices. Returns how many are still waiting. */
  advance = (id: number, maxTicks: number) => this.write<number>('advance', { id, max_ticks: maxTicks })
}

export const isTestnet = (network: Network) => network.passphrase === Networks.TESTNET

function bytes(hexText: string): Uint8Array {
  return Uint8Array.from(hexText.match(/../g) ?? [], (h) => parseInt(h, 16))
}

/**
 * Throws with the network's reason when a transaction was sent and then refused; the SDK would only fail to read the
 * missing answer. `resource_limit_exceeded` is normal now and then: the oracle published a price between the estimate
 * and the execution, so there was more to do than was paid for. Nothing changed on the ledger, and the next try works.
 */
export function landed(answer: { status: string; txHash?: string; resultXdr?: unknown } | undefined) {
  if (answer?.status !== 'FAILED') return
  const why = JSON.stringify(answer.resultXdr ?? null).match(/"invoke_host_function":"(\w+)"/)?.[1] ?? 'no reason given'
  throw new Error(`The network refused the transaction (${why}) ${answer.txHash ?? ''}`.trim())
}

function unwrap(value: Raw): Raw {
  return value && typeof value.unwrap === 'function' ? value.unwrap() : value
}

function toRecord(raw: Raw): Record {
  return {
    id: raw.id,
    owner: raw.owner,
    operator: raw.operator,
    terms: {
      rulesHash: hex(raw.terms.rules_hash),
      asset: raw.terms.asset,
      costBps: raw.terms.cost_bps,
      minStopBps: raw.terms.min_stop_bps,
      maxStopBps: raw.terms.max_stop_bps,
      maxHold: Number(raw.terms.max_hold),
      endsAt: Number(raw.terms.ends_at),
    },
    registeredAt: Number(raw.registered_at),
    status: STATUSES[raw.status],
    finishedAt: Number(raw.finished_at),
    revealed: raw.revealed,
    started: raw.started,
    score: {
      trades: raw.score.trades,
      wins: raw.score.wins,
      unverified: raw.score.unverified,
      netR: r(raw.score.net_r),
      wonR: r(raw.score.won_r),
      lostR: r(raw.score.lost_r),
      maxDrawdownR: r(raw.score.max_drawdown_r),
    },
  }
}

function toTrade(raw: Raw): Trade {
  return {
    no: raw.no,
    side: SIDES[raw.side],
    stopBps: raw.stop_bps,
    targetBps: raw.target_bps,
    signalAt: Number(raw.signal_at),
    entry: price(raw.entry),
    entryAt: Number(raw.entry_at),
    exitSignalAt: Number(raw.exit_signal_at),
    exit: price(raw.exit),
    exitAt: Number(raw.exit_at),
    reason: REASONS[raw.reason],
    r: r(raw.r),
  }
}
