import { createHmac, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { contract, Keypair, rpc } from '@stellar/stellar-sdk'
import { achieved, claimed } from '../lib/claim.ts'
import { tradeResult } from '../lib/check.ts'
import { SITE_URL, TESTNET } from '../lib/config.ts'
import { Registry } from '../lib/registry.ts'
import { readStrategy } from '../lib/rulesfile.ts'
import type { Position, Record } from '../lib/types.ts'
import { adopt, readKept, seal, type KeptFile, type SealOptions } from './seal.ts'

/** A mistake of the caller, with a code the product can put into words. */
export class Refused extends Error {
  readonly status: number
  constructor(code: string, status = 409) {
    super(code)
    this.status = status
  }
}

/** Same member, same address. Without the seed nobody can tell which address belongs to whom. */
export const ownerOf = (seed: string, member: string): Keypair =>
  Keypair.fromRawEd25519Seed(createHmac('sha256', seed).update(`tradora-registry/owner/${member}`).digest())

export function sameSecret(a: string, b: string): boolean {
  const digest = (v: string) => createHmac('sha256', 'compare').update(v).digest()
  return timingSafeEqual(digest(a), digest(b))
}

export interface Settings {
  seed: string
  folder: string
  operator: string
  /** Tests one member may have running at the same time. */
  limit: number
}

/**
 * Seals and manages records for people who have no wallet: every member of a product gets an address of their own, so
 * the public trader page shows all of their tests, the abandoned ones too. Test network only.
 */
export class Members {
  private readonly settings: Settings
  private readonly reader = new Registry()
  /** One write at a time: two transactions of one account would collide. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(settings: Settings) {
    this.settings = settings
    mkdirSync(settings.folder, { recursive: true })
  }

  private path = (id: number) => join(this.settings.folder, `${id}.json`)
  private kept = (id: number): KeptFile | null => (existsSync(this.path(id)) ? readKept(this.path(id)) : null)

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => {})
    return next
  }

  private signer(member: string): { registry: Registry; address: string } {
    const keypair = ownerOf(this.settings.seed, member)
    const { signTransaction } = contract.basicNodeSigner(keypair, TESTNET.passphrase)
    return { address: keypair.publicKey(), registry: new Registry(TESTNET, { address: keypair.publicKey(), signTransaction }) }
  }

  private async records(member: string): Promise<Record[]> {
    const ids = await this.reader.recordsOf(ownerOf(this.settings.seed, member).publicKey())
    const records = await Promise.all(ids.map((id) => this.reader.record(id)))
    await adopt(this.settings.folder, records)
    return records
  }

  /** The record, if it belongs to this member. A foreign record answers like one that does not exist. */
  private async own(member: string, id: number): Promise<Record> {
    const record = (await this.records(member)).find((r) => r.id === id)
    if (!record) throw new Refused('NOT_FOUND', 404)
    return record
  }

  private view(record: Record, live: Position | null) {
    const kept = this.kept(record.id)
    const strategy = kept && readStrategy(kept.text)
    return {
      id: record.id,
      url: `${SITE_URL}#/r/${record.id}`,
      owner: record.owner,
      ref: kept?.ref ?? null,
      market: record.terms.asset,
      timeframe: strategy?.timeframe ?? null,
      side: strategy?.rules.side ?? null,
      status: record.status,
      registeredAt: record.registeredAt,
      endsAt: record.terms.endsAt,
      finishedAt: record.finishedAt,
      published: record.revealed,
      costBps: record.terms.costBps,
      claimed: strategy?.backtest ? { ...claimed(strategy.backtest), from: strategy.backtest.from, to: strategy.backtest.to } : null,
      achieved: achieved(record.score, record.registeredAt, record.finishedAt || Math.min(Date.now() / 1000, record.terms.endsAt)),
      netR: record.score.netR,
      unverified: record.score.unverified,
      live: live && { no: live.no, phase: live.phase, side: live.side, signalAt: live.signalAt, entry: live.entry || null, stopBps: live.stopBps, targetBps: live.targetBps },
    }
  }

  /** Newest first. */
  async list(member: string) {
    const records = await this.records(member)
    const views = await Promise.all(records.map(async (r) => this.view(r, r.status === 'running' ? await this.reader.position(r.id) : null)))
    return views.reverse()
  }

  async show(member: string, id: number) {
    const record = await this.own(member, id)
    const [live, trades, price] = await Promise.all([
      this.reader.position(id),
      this.reader.trades(id, record.score.trades),
      // Decoration: without a price the open trade is shown without its result so far.
      this.reader.oraclePrice(record.terms.asset).catch(() => null),
    ])
    const now = live?.entry && price
      ? { price: price.price, at: price.at, r: tradeResult({ side: live.side, entry: live.entry, exit: price.price, stopBps: live.stopBps, reason: 'signal' }, record.terms.costBps) }
      : null
    return { ...this.view(record, live), now, trades: trades.reverse() }
  }

  seal(member: string, text: string, options: Omit<SealOptions, 'operator'> & { publish: boolean }) {
    return this.inTurn(async () => {
      const strategy = readStrategy(text)
      const { registry, address } = this.signer(member)
      const server = new rpc.Server(TESTNET.rpcUrl)
      const known = await server.getAccount(address).then(() => true, () => false)
      if (!known) await server.fundAddress(address)
      const running = (await this.records(member)).filter((r) => r.status === 'running')
      // Asked again after a lost answer: the record that already exists is the answer.
      const twin = running.find((r) => options.ref?.key && this.kept(r.id)?.ref?.key === options.ref.key)
      if (!twin && running.length >= this.settings.limit) throw new Refused('TOO_MANY')
      const { id } = twin ?? (await seal(registry, strategy, this.settings.folder, { ...options, ref: { ...options.ref, owner: address }, operator: this.settings.operator }))
      const file = this.kept(id)!
      if (options.publish && !twin?.revealed) await registry.reveal(id, file.salt, file.text)
      return { id }
    })
  }

  publish(member: string, id: number) {
    return this.inTurn(async () => {
      if ((await this.own(member, id)).revealed) return { id }
      const file = this.kept(id)
      if (!file) throw new Refused('NO_FILE')
      await this.signer(member).registry.reveal(id, file.salt, file.text)
      return { id }
    })
  }

  /** Gives a test up. It stays public, marked as stopped early. */
  stop(member: string, id: number) {
    return this.inTurn(async () => {
      if ((await this.own(member, id)).status !== 'running') return { id }
      if (await this.reader.position(id)) throw new Refused('TRADE_OPEN')
      await this.signer(member).registry.finish(id)
      return { id }
    })
  }

  /**
   * Deletes everything kept here about a member, without asking the ledger: it has to work while Stellar is down. The
   * ledger cannot forget, but nothing on it leads back to a person: the address can only be worked out with the seed
   * and the member's identifier.
   */
  forget(member: string) {
    return this.inTurn(async () => {
      const mine = ownerOf(this.settings.seed, member).publicKey()
      const files = readdirSync(this.settings.folder).filter((name) => name.endsWith('.json') && ownerIn(join(this.settings.folder, name)) === mine)
      for (const name of files) unlinkSync(join(this.settings.folder, name))
      return { deleted: files.length }
    })
  }
}

function ownerIn(path: string): string | undefined {
  try {
    return readKept(path).ref?.owner
  } catch {
    return undefined
  }
}
