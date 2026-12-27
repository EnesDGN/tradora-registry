import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { makeRulesFile, readStrategy, rulesHash } from '../lib/rulesfile.ts'
import { Members, ownerOf, sameSecret } from './members.ts'
import { adopt } from './seal.ts'

test('the address of a member never changes: with another one their records would be lost', () => {
  assert.equal(ownerOf('a seed for this test only', 'member-1').publicKey(), 'GBM2R2UIJUH24OHRYGYUFPPWFKCEANFCJ3H5TXC76VL4EQ754Z7CAGAF')
  assert.notEqual(ownerOf('a seed for this test only', 'member-2').publicKey(), ownerOf('a seed for this test only', 'member-1').publicKey())
  assert.notEqual(ownerOf('another seed', 'member-1').publicKey(), ownerOf('a seed for this test only', 'member-1').publicKey())
})

test('secrets of different length are compared without an error', () => {
  assert.equal(sameSecret('Bearer x', 'Bearer x'), true)
  assert.equal(sameSecret('', 'Bearer x'), false)
})

test('a rules file left behind by a broken connection finds its record', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'registry-'))
  const file = makeRulesFile(readStrategy(JSON.stringify(STRATEGY)))
  writeFileSync(join(folder, 'pending-1.json'), JSON.stringify(file))
  writeFileSync(join(folder, 'pending-0.json'), '{"format":')
  await adopt(folder, [{ id: 4, terms: { rulesHash: 'ab'.repeat(32) } }])
  assert.deepEqual(readdirSync(folder), ['pending-0.json', 'pending-1.json'])
  await adopt(folder, [{ id: 5, terms: { rulesHash: await rulesHash(file) } }])
  // The damaged file of somebody else stays where it is and stops nobody.
  assert.deepEqual(readdirSync(folder), ['5.json', 'pending-0.json'])
})

test('forgetting a member deletes their files only, without asking the ledger', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'registry-'))
  const members = new Members({ seed: 'seed', folder, operator: 'G', limit: 3 })
  const file = (member: string) => JSON.stringify({ ...makeRulesFile(readStrategy(JSON.stringify(STRATEGY))), ref: { owner: ownerOf('seed', member).publicKey() } })
  writeFileSync(join(folder, '1.json'), file('member-1'))
  writeFileSync(join(folder, '2.json'), file('member-2'))
  writeFileSync(join(folder, 'pending-3.json'), file('member-1'))
  writeFileSync(join(folder, 'pending-4.json'), 'damaged')
  assert.deepEqual(await members.forget('member-1'), { deleted: 2 })
  assert.deepEqual(readdirSync(folder), ['2.json', 'pending-4.json'])
})

const STRATEGY = {
  market: 'BTC',
  timeframe: '1h',
  candles: 'hyperliquid',
  description: 'test',
  rules: {
    side: 'long',
    entry_logic: 'AND',
    entry_conditions: [{ left_operand: { type: 'INDICATOR', name: 'RSI', period: 14 }, operator: 'less_than', right_operand: { type: 'CONSTANT', value: 30 } }],
    exit_conditions: [],
    stop_loss: { type: 'percent', value: 2 },
    take_profit: { type: 'percent', value: 4 },
  },
}
