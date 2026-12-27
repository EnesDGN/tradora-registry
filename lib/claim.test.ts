import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ownerOf, sameSecret } from '../tools/members.ts'
import { adopt, readKept } from '../tools/seal.ts'
import { achieved, claimed, type Claim } from './claim.ts'
import type { Strategy } from './rules.ts'
import { makeRulesFile, readStrategy, rulesHash } from './rulesfile.ts'

const claim: Claim = { from: 1_780_000_000, to: 1_788_640_000, trades: 40, wins: 18, net_r: 6, max_drawdown_r: 7.5, cost_bps: 14 }
const strategy = (backtest?: unknown) => ({
  market: 'BTC', timeframe: '1h', candles: 'hyperliquid', description: 'test',
  rules: {
    side: 'long', entry_logic: 'AND', exit_conditions: [],
    entry_conditions: [{ left_operand: { type: 'INDICATOR', name: 'RSI', period: 14 }, operator: 'less_than', right_operand: { type: 'CONSTANT', value: 30 } }],
    stop_loss: { type: 'percent', value: 2 }, take_profit: { type: 'percent', value: 4 },
  },
  ...(backtest === undefined ? {} : { backtest }),
}) as Strategy

test('a sealed backtest comes back as it was written, and rules without one stay valid', () => {
  assert.deepEqual(readStrategy(JSON.stringify(strategy(claim))).backtest, claim)
  assert.equal(readStrategy(JSON.stringify(strategy())).backtest, undefined)
})

test('a backtest that makes no sense is refused', () => {
  const bad: unknown[] = [null, [], 'great', {}, { ...claim, wins: 41 }, { ...claim, trades: 0 }, { ...claim, to: claim.from }, { ...claim, net_r: '6' }, { ...claim, sharpe: 3 }, { ...claim, max_drawdown_r: -1 }]
  for (const b of bad) {
    assert.throws(() => readStrategy(JSON.stringify(strategy(b))), /Unsupported rules/, JSON.stringify(b))
    assert.throws(() => makeRulesFile(strategy(b)), /Unsupported rules/)
  }
})

test('both sides of the comparison use the same measures', () => {
  assert.deepEqual(claimed(claim), { days: 100, trades: 40, winRate: 0.45, averageR: 0.15, maxDrawdownR: 7.5 })
  const score = { trades: 4, wins: 1, unverified: 0, netR: -2, wonR: 1, lostR: 3, maxDrawdownR: 3 }
  assert.deepEqual(achieved(score, 1000, 1000 + 2 * 86_400), { days: 2, trades: 4, winRate: 0.25, averageR: -0.5, maxDrawdownR: 3 })
  assert.deepEqual(achieved({ ...score, trades: 0 }, 1000, 1000), { days: 0, trades: 0, winRate: null, averageR: null, maxDrawdownR: null })
})

test('a member keeps one address, and another seed or member gives another one', () => {
  const address = (seed: string, member: string) => ownerOf(seed, member).publicKey()
  assert.equal(address('seed', 'a'), address('seed', 'a'))
  assert.equal(new Set([address('seed', 'a'), address('seed', 'b'), address('other', 'a')]).size, 3)
  assert.ok(sameSecret('Bearer x', 'Bearer x') && !sameSecret('Bearer x', 'Bearer y') && !sameSecret('', 'Bearer x'))
})

test('a registration whose answer was lost gets its rules file back', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'registry-'))
  const file = makeRulesFile(strategy(claim))
  writeFileSync(join(folder, 'pending-1.json'), JSON.stringify({ ...file, ref: { key: 'k' } }))
  writeFileSync(join(folder, 'pending-2.json'), JSON.stringify(makeRulesFile(strategy())))
  await adopt(folder, [{ id: 9, terms: { rulesHash: await rulesHash(file) } }])
  assert.deepEqual(readdirSync(folder).sort(), ['9.json', 'pending-2.json'])
  assert.equal(readKept(join(folder, '9.json')).ref?.key, 'k')
  rmSync(folder, { recursive: true })
})
