import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Candle } from './market.ts'
import { atr, conditionSeries, entryAt, stopRange, unsupported, type Condition, type Rules } from './rules.ts'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/engine.json', import.meta.url), 'utf8')) as {
  candles: number[][]
  conditions: { name: string; condition: Condition; signals: number[] }[]
  atr14: { [i: string]: number }
}
const candles: Candle[] = fixture.candles.map(([time, open, high, low, close]) => ({ time, open, high, low, close }))
const WARMUP = 100
const rules = (entry: Condition[], more: Partial<Rules> = {}): Rules => ({
  side: 'long',
  entry_logic: 'AND',
  entry_conditions: entry,
  exit_conditions: [],
  stop_loss: { type: 'percent', value: 2 },
  take_profit: { type: 'percent', value: 4 },
  ...more,
})

for (const { name, condition, signals } of fixture.conditions) {
  test(`same signals as the Tradora engine: ${name}`, () => {
    const series = conditionSeries(rules([condition]), candles, 'entry')
    // The first candles only feed the indicators. The runner and the replay load 500 of them.
    const settled = signals.filter((i) => i >= WARMUP)
    assert.ok(settled.length > 0)
    assert.deepEqual(series.flatMap((on, i) => (on && i >= WARMUP ? [i] : [])), settled)
  })
}

test('a signal never depends on later candles', () => {
  for (const { condition } of fixture.conditions) {
    const full = conditionSeries(rules([condition]), candles, 'entry')
    for (const cut of [120, 333, 512]) {
      assert.deepEqual(conditionSeries(rules([condition]), candles.slice(0, cut), 'entry'), full.slice(0, cut))
    }
  }
})

test('stop and target distances', () => {
  const any = fixture.conditions[0].condition
  assert.deepEqual(entryAt(rules([any]), candles, 100, stopRange(rules([any]), candles)), { side: 'long', stopBps: 200, targetBps: 400 })
  const byAtr = rules([any], { stop_loss: { type: 'atr', value: 2 }, take_profit: { type: 'rr_ratio', value: 3 } })
  const range = atr(candles, 14)
  for (const [i, value] of Object.entries(fixture.atr14)) assert.ok(Math.abs(range[+i] - value) < 1e-3)
  const { stopBps, targetBps } = entryAt(byAtr, candles, 200, stopRange(byAtr, candles.slice(0, 201)))!
  assert.equal(stopBps, Math.round((range[200] * 2 * 10_000) / candles[200].close))
  assert.ok(Math.abs(targetBps - stopBps * 3) <= 2)
  assert.equal(entryAt(rules([any], { stop_loss: { type: 'percent', value: 3 } }), candles, 100, { minStopBps: 100, maxStopBps: 200 }), null)
})

test('rules it cannot run are refused, never ignored', () => {
  const [{ condition }] = fixture.conditions
  const strange = { ...condition, left_operand: { type: 'INDICATOR', name: 'MACD', period: 12 } } as unknown as Condition
  assert.equal(unsupported(rules([condition])).length, 0)
  assert.equal(unsupported(rules([condition, strange])).length, 1)
  assert.throws(() => conditionSeries(rules([strange]), candles, 'entry'), /Unsupported rules/)
})
