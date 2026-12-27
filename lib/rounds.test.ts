import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rounds } from '../tools/env.ts'

test('what fails is tried again after the others, and every failure is reported', async () => {
  const order: string[] = []
  const failures: string[] = []
  let busy = 2
  const work = async (name: string) => {
    order.push(name)
    if (name === 'down' || (name === 'busy' && busy-- > 0)) throw new Error('queue full')
  }
  await rounds(['busy', 'fine', 'down'], work, (name) => failures.push(name), 4, 1)
  assert.deepEqual(order, ['busy', 'fine', 'down', 'busy', 'down', 'busy', 'down', 'down'])
  assert.deepEqual(failures, ['busy', 'down', 'busy', 'down', 'down', 'down'])
})
