import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retry } from '../tools/env.ts'

test('a busy network is tried again, a lasting error is reported', async () => {
  let calls = 0
  const busyTwice = async () => { if (++calls < 3) throw new Error('queue full'); return 'sent' }
  assert.equal(await retry(busyTwice, 4, 1), 'sent')
  assert.equal(calls, 3)
  calls = 0
  await assert.rejects(retry(async () => { calls++; throw new Error('down') }, 4, 1), /down/)
  assert.equal(calls, 4)
})
