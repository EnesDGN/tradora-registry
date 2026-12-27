/**
 * Checks the registry from the outside. No account, no key, no setup.
 *   node tools/audit.ts [record id]
 */
import { checkArithmetic, replay } from '../lib/check.ts'
import { TESTNET } from '../lib/config.ts'
import { fetchCandles, TIMEFRAMES } from '../lib/market.ts'
import { Registry } from '../lib/registry.ts'
import { history } from '../lib/rules.ts'
import { readStrategy, rulesHash } from '../lib/rulesfile.ts'
import { signed, stamp } from './env.ts'

const registry = new Registry(TESTNET)
const only = Number(process.argv[2]) || 0
const records = (await registry.allRecords()).filter((r) => !only || r.id === only)
let failed = 0

console.log(`Registry ${TESTNET.registry} on ${TESTNET.name}: ${records.length} record(s)\n`)
for (const record of records) {
  const [trades, live, profile] = await Promise.all([
    registry.trades(record.id, record.score.trades),
    registry.position(record.id),
    registry.profile(record.owner),
  ])
  const problems = checkArithmetic(record, trades)
  if (record.started !== trades.length + (live ? 1 : 0)) problems.push('A started trade is not accounted for')

  console.log(`#${record.id} ${record.terms.asset}, ${record.status}, registered ${stamp(record.registeredAt)}`)
  console.log(`   owner registered ${profile.registered}, stopped early ${profile.stoppedEarly}`)
  console.log(`   ${trades.length} closed trade(s), ${signed(record.score.netR)}, drawdown ${record.score.maxDrawdownR.toFixed(2)}R, unverified ${record.score.unverified}`)

  const rules = await registry.rules(record.id)
  if (rules) {
    if ((await rulesHash(rules)) !== record.terms.rulesHash) problems.push('The published rules do not match the hash')
    try {
      const strategy = readStrategy(rules.text)
      const warmup = history(strategy.rules) * TIMEFRAMES[strategy.timeframe]
      const { lines, unchecked } = replay(strategy, record, trades, live, await fetchCandles(strategy.market, strategy.timeframe, record.registeredAt - warmup))
      const count = (v: string) => lines.filter((l) => l.verdict === v).length
      console.log(`   replay of the published rules: ${count('matched')} matched, ${count('missing')} missing, ${count('extra')} extra${unchecked ? `, ${unchecked} trade(s) older than the public candles` : ''}`)
      for (const l of lines) if (l.verdict !== 'matched') console.log(`   DEVIATION ${l.verdict} ${l.signal} at ${stamp(l.at)}`)
    } catch (error) {
      console.log(`   replay not possible: ${(error as Error).message}`)
    }
  } else {
    console.log('   rules still private')
  }
  for (const p of problems) console.log(`   PROBLEM ${p}`)
  failed += problems.length
}
console.log(failed ? `\n${failed} problem(s) found` : '\nEvery stored result matches an independent recalculation.')
process.exit(failed ? 1 : 0)
