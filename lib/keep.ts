import { MAX_TICKS } from './config.ts'
import type { Registry } from './registry.ts'
import type { Record } from './types.ts'

export interface KeepResult {
  id: number
  waiting: number
  closed: boolean
  finished?: boolean
  hash: string
}

/**
 * One keeper round for a record: checks every waiting oracle price, then closes the book when the test is over.
 * Anyone can run it for any record. Returns null when there was nothing to do.
 */
export async function keep(registry: Registry, record: Record, now = Date.now() / 1000): Promise<KeepResult | null> {
  if (record.status !== 'running') return null
  let position = await registry.position(record.id)
  if (!position) {
    if (now < record.terms.endsAt) return null
    const { hash } = await registry.finish(record.id)
    return { id: record.id, waiting: 0, closed: false, finished: true, hash }
  }
  if (position.cursor > now) return null
  let last = { result: 0, hash: '' }
  // A day of prices needs four rounds. The limit only guards against an endless loop.
  for (let round = 0; round < 6; round++) {
    last = await registry.advance(record.id, MAX_TICKS)
    if (last.result === 0) break
  }
  position = await registry.position(record.id)
  return { id: record.id, waiting: last.result, closed: !position, hash: last.hash }
}
