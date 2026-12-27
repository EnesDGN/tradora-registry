import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkArithmetic, firstBlindTick, replay, tradeResult } from './check.ts'
import type { Candle } from './market.ts'
import { makeRulesFile, parseRulesFile, readStrategy, rulesHash } from './rulesfile.ts'
import type { Strategy } from './rules.ts'
import { averageRange } from './stats.ts'
import type { Record, Trade } from './types.ts'

const HOUR = 3600
const start = 1_790_000_000 - (1_790_000_000 % HOUR)

const strategy: Strategy = {
  market: 'BTC',
  timeframe: '1h',
  candles: 'hyperliquid',
  description: 'Buy when a candle closes above 110',
  rules: {
    side: 'long',
    entry_logic: 'AND',
    entry_conditions: [{ left_operand: { type: 'PRICE', field: 'close' }, operator: 'greater_than', right_operand: { type: 'CONSTANT', value: 110 } }],
    exit_conditions: [],
    stop_loss: { type: 'percent', value: 2 },
    take_profit: { type: 'percent', value: 4 },
  },
}

const record = (score: Partial<Record['score']> = {}): Record => ({
  id: 1, owner: 'G', operator: 'G', status: 'completed', finishedAt: start + 100 * HOUR, revealed: true, started: 1,
  registeredAt: start,
  terms: { rulesHash: '', asset: 'BTC', costBps: 10, minStopBps: 200, maxStopBps: 200, maxHold: 86_400, endsAt: start + 100 * HOUR },
  score: { trades: 0, wins: 0, unverified: 0, netR: 0, wonR: 0, lostR: 0, maxDrawdownR: 0, ...score },
})

const trade = (more: Partial<Trade> = {}): Trade => ({
  no: 1, side: 'long', stopBps: 200, targetBps: 400, signalAt: start + 5 * HOUR + 30, entry: 100, entryAt: start + 5 * HOUR + 600,
  exitSignalAt: 0, exit: 104, exitAt: start + 7 * HOUR, reason: 'target', r: 1.95, ...more,
})

test('trade results in R', () => {
  assert.ok(Math.abs(tradeResult(trade(), 10) - 1.95) < 1e-9)
  assert.ok(Math.abs(tradeResult(trade({ side: 'short', exit: 98 }), 10) - 0.95) < 1e-9)
  assert.ok(Math.abs(tradeResult(trade({ reason: 'unverified', exit: 0 }), 10) + 2.05) < 1e-9)
})

test('fills must come from a period after the signal', () => {
  assert.equal(firstBlindTick(1200), 1500)
  assert.equal(firstBlindTick(1201), 1800)
})

test('the arithmetic check passes honest records and catches edited ones', () => {
  const honest = record({ trades: 1, wins: 1, netR: 1.95, wonR: 1.95 })
  assert.deepEqual(checkArithmetic(honest, [trade()]), [])
  assert.equal(checkArithmetic(honest, [trade({ r: 2.5 })]).length, 1)
  assert.ok(checkArithmetic({ ...honest, score: { ...honest.score, netR: 3 } }, [trade()]).length > 0)
  assert.equal(checkArithmetic(honest, [trade({ entryAt: start + 5 * HOUR + 300 })]).length, 1)
})

test('replay finds signals that were skipped and signals that were made up', () => {
  const candles: Candle[] = Array.from({ length: 40 }, (_, i) => {
    const close = [4, 12, 20].includes(i) ? 120 : 100
    return { time: start + i * HOUR, open: 100, high: Math.max(100, close), low: 100, close }
  })
  // Candle 4 closes at hour 5: sent. Candle 12: not sent. Candle 20: sent as a short, which the rules never said.
  const trades = [
    trade(),
    trade({ no: 2, side: 'short', signalAt: start + 21 * HOUR + 30, exitAt: start + 22 * HOUR }),
  ]
  const { lines } = replay(strategy, record(), trades, null, candles)
  assert.deepEqual(lines.map((l) => l.verdict), ['matched', 'missing', 'extra'])
  assert.equal(lines[1].at, start + 13 * HOUR)
})

test('replay finds trades closed by hand and exits that were ignored', () => {
  const low = { left_operand: { type: 'PRICE', field: 'close' }, operator: 'less_than', right_operand: { type: 'CONSTANT', value: 90 } } as const
  const withExit: Strategy = { ...strategy, rules: { ...strategy.rules, exit_conditions: [low] } }
  // Entry when candle 4 closes at hour 5, exit rule true when candle 9 closes at hour 10.
  const candles: Candle[] = Array.from({ length: 40 }, (_, i) => {
    const close = i === 4 ? 120 : i === 9 ? 80 : 100
    return { time: start + i * HOUR, open: 100, high: 120, low: 80, close }
  })
  const exit = (rules: Strategy, more: Partial<Trade>) =>
    replay(rules, record(), [trade(more)], null, candles).lines.filter((l) => l.signal === 'exit').map((l) => l.verdict)
  assert.deepEqual(exit(withExit, { reason: 'signal', exitSignalAt: start + 10 * HOUR + 20, exitAt: start + 10 * HOUR + 600 }), ['matched'])
  assert.deepEqual(exit(withExit, { reason: 'signal', exitSignalAt: start + 7 * HOUR - 400, exitAt: start + 7 * HOUR }), ['extra'])
  assert.deepEqual(exit(withExit, { reason: 'signal', exitSignalAt: start + 14 * HOUR - 400, exitAt: start + 14 * HOUR }), ['missing'])
  assert.deepEqual(exit(withExit, { reason: 'stop', exitAt: start + 14 * HOUR }), ['missing'])
  assert.deepEqual(exit(withExit, { reason: 'stop', exitAt: start + 8 * HOUR }), [])
  assert.deepEqual(exit(strategy, { reason: 'signal', exitSignalAt: start + 7 * HOUR - 400, exitAt: start + 7 * HOUR }), ['extra'])
})

test('signals older than the public candles are left open, not held against the trader', () => {
  const candles: Candle[] = Array.from({ length: 60 }, (_, i) => {
    const close = [4, 30, 50].includes(i) ? 120 : 100
    return { time: start + i * HOUR, open: 100, high: Math.max(100, close), low: 100, close }
  })
  // Two honest trades; the signal of candle 50 was skipped.
  const trades = [trade(), trade({ no: 2, signalAt: start + 31 * HOUR + 30, exitAt: start + 33 * HOUR })]
  const verdicts = (from: number) => {
    const { lines, unchecked } = replay(strategy, record(), trades, null, candles.slice(from))
    return [lines.map((l) => l.verdict), unchecked]
  }
  assert.deepEqual(verdicts(0), [['matched', 'matched', 'missing'], 0])
  assert.deepEqual(verdicts(10), [['matched', 'missing'], 1])
  assert.deepEqual(verdicts(40), [['missing'], 2])
  assert.deepEqual(replay(strategy, record(), trades, null, []), { lines: [], unchecked: 2 })
})

test('one signal answers one candle only', () => {
  const step = 300
  const fast: Strategy = { ...strategy, timeframe: '5m' }
  // Two closes in a row give a signal, the trader sends one after the second.
  const candles: Candle[] = Array.from({ length: 40 }, (_, i) => ({ time: start + i * step, open: 100, high: 120, low: 100, close: i === 4 || i === 5 ? 120 : 100 }))
  const { lines } = replay(fast, record(), [trade({ signalAt: start + 6 * step + 20 })], null, candles)
  assert.deepEqual(lines.map((l) => l.verdict), ['matched'])
})

test('rules from a stranger are refused unless every part can be run', () => {
  const text = (change: object, rules: object = {}) => JSON.stringify({ ...strategy, ...change, rules: { ...strategy.rules, ...rules } })
  assert.deepEqual(readStrategy(text({})), strategy)
  const bad = [
    text({}, { side: 'words' }), text({ market: { toString: 1 } }), text({ timeframe: 'toString' }), text({ timeframe: '7m' }), text({ note: 'x' }),
    text({}, { only_if: 'I feel like it' }), text({}, { stop_loss: { type: 'percent', value: 2, trailing: true } }), text({}, { stop_loss: { type: 'percent', value: '2' } }),
    text({}, { entry_conditions: [{ ...strategy.rules.entry_conditions[0], timeframe: '4h' }] }), text({}, { entry_conditions: {} }), text({}, { entry_conditions: [null] }),
    text({}, { entry_conditions: [{ left_operand: { type: 'INDICATOR', name: 'SMA', period: 700 }, operator: 'less_than', right_operand: { type: 'CONSTANT', value: 1 } }] }),
    'null', '[]', '{}', '{"rules":null}', 'just words',
  ]
  for (const rules of bad) assert.throws(() => readStrategy(rules), /./, rules)
})

test('replay refuses rules written for another market', () => {
  assert.throws(() => replay({ ...strategy, market: 'ETH' }, record(), [], null, []), /for ETH/)
})

test('the rules file round-trips and any edit changes the hash', async () => {
  const file = makeRulesFile(strategy)
  const again = parseRulesFile(JSON.stringify(file))
  assert.deepEqual(readStrategy(again.text), strategy)
  const hash = await rulesHash(file)
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(await rulesHash(again), hash)
  assert.notEqual(await rulesHash({ ...file, text: file.text.replace('110', '111') }), hash)
  // sha256 of 32 zero bytes followed by "abc", worked out with a separate tool
  assert.equal(await rulesHash({ salt: '00'.repeat(32), text: 'abc' }), '365aa7d8f7f9402c4b9434502b4cc89ddb09fe50d7cd95b493b834c62d5a5370')
})

test('the average range is wide for few trades and repeatable', () => {
  const few = averageRange([{ r: 2 }, { r: -1 }, { r: -1 }, { r: 2 }])!
  assert.ok(few.low < 0 && few.high > 0)
  assert.deepEqual(averageRange([{ r: 2 }, { r: -1 }, { r: -1 }, { r: 2 }]), few)
  assert.equal(averageRange([{ r: 1 }]), null)
})
