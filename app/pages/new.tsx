import { useEffect, useState } from 'react'
import { makeRulesFile, rulesHash, type RulesFile } from '../../lib/rulesfile.ts'
import { stopRange, type Condition, type Rules, type Strategy } from '../../lib/rules.ts'
import type { Side } from '../../lib/types.ts'
import { explain } from '../explain.ts'
import { useT } from '../i18n.ts'
import { percent } from '../format.ts'
import { Field } from '../parts.tsx'
import { download, keepRules } from '../saved.ts'
import { signedRegistry, walletFile } from '../wallet.ts'
import { Action, RuleRows } from './record.tsx'

type Template = 'rsi' | 'ema' | 'breakout'
const MARKETS = ['BTC', 'ETH', 'SOL', 'XRP', 'ADA', 'AVAX', 'DOT', 'LINK', 'ATOM', 'XLM', 'UNI']

const rsi = (period: number) => ({ type: 'INDICATOR', name: 'RSI', period }) as const
const ema = (period: number) => ({ type: 'INDICATOR', name: 'EMA', period }) as const
const close = { type: 'PRICE', field: 'close' } as const

function entry(template: Template, side: Side): Condition {
  const long = side === 'long'
  switch (template) {
    case 'rsi':
      return { left_operand: rsi(14), operator: long ? 'less_than' : 'greater_than', right_operand: { type: 'CONSTANT', value: long ? 30 : 70 } }
    case 'ema':
      return { left_operand: ema(9), operator: long ? 'crosses_above' : 'crosses_below', right_operand: ema(21) }
    case 'breakout':
      return { left_operand: close, operator: long ? 'crosses_above' : 'crosses_below', right_operand: { type: 'STRUCTURE_SIGNAL', name: long ? 'highest_high' : 'lowest_low', period: 20 } }
  }
}

export function NewPage() {
  const { t, lang } = useT()
  const [template, setTemplate] = useState<Template>('rsi')
  const [market, setMarket] = useState('BTC')
  const [timeframe, setTimeframe] = useState('1h')
  const [side, setSide] = useState<Side>('long')
  const [stop, setStop] = useState('2')
  const [target, setTarget] = useState('4')
  const [cost, setCost] = useState('10')
  const [hold, setHold] = useState('2')
  const [days, setDays] = useState('30')
  const [file, setFile] = useState<RulesFile>()
  const [hash, setHash] = useState('')
  const [saved, setSaved] = useState(false)
  const [done, setDone] = useState<number>()

  const inRange = (v: string) => +v >= 0.2 && +v <= 50
  const valid = inRange(stop) && inRange(target)
  const rules: Rules = {
    side, entry_logic: 'AND', entry_conditions: [entry(template, side)], exit_conditions: [],
    stop_loss: { type: 'percent', value: +stop || 0 }, take_profit: { type: 'percent', value: +target || 0 },
  }
  const rows = explain({ market, timeframe, rules }, t, lang)
  const terms: [string, string][] = [
    [t.cost, percent(+cost / 100, lang, 2)],
    [t.hold, `${hold} ${t.daysUnit}`],
    [t.days, `${days} ${t.daysUnit}`],
  ]

  // Any change makes a new file with a new salt, so the saved file and the hash can never drift apart.
  useEffect(() => {
    setSaved(false)
    setHash('')
    setFile(undefined)
    if (!valid) return
    const strategy: Strategy = { market, timeframe, candles: 'hyperliquid', description: rows.map(([label, text]) => `${label}: ${text}`).join('. '), rules }
    const next = makeRulesFile(strategy)
    let current = true
    rulesHash(next).then((h) => {
      if (!current) return
      setFile(next)
      setHash(h)
    })
    return () => { current = false }
  }, [template, market, timeframe, side, stop, target, lang])

  const save = () => {
    download(`tradora-rules-${market.toLowerCase()}-${hash.slice(0, 8)}.json`, JSON.stringify(file, null, 2))
    setSaved(true)
  }

  const seal = async () => {
    const registry = await signedRegistry()
    // Kept before sending: the record can exist even when the answer never arrives.
    keepRules(hash, file!)
    const known = (await registry.allRecords().catch(() => [])).find((r) => r.terms.rulesHash === hash)
    if (known) return setDone(known.id)
    const { result } = await registry.register(registry.signer!.address, {
      rulesHash: hash, asset: market, costBps: +cost, ...stopRange(rules, []), maxHold: +hold * 86_400, endsAt: Math.floor(Date.now() / 1000) + +days * 86_400,
    })
    setDone(result)
  }

  return (
    <section className="wrap page">
      <a className="back" href="#/">{t.back}</a>
      <h1>{t.newTitle}</h1>
      <p className="lead">{t.newText}</p>
      <div className="new">
        <fieldset disabled={done !== undefined}>
          <div className="choices" role="radiogroup" aria-label={t.startFrom}>
            {(['rsi', 'ema', 'breakout'] as Template[]).map((name) => (
              <button key={name} type="button" role="radio" aria-checked={template === name} onClick={() => setTemplate(name)}>{t.template[name]}</button>
            ))}
          </div>
          <div className="form-grid">
            <Field label={t.market}><select value={market} onChange={(e) => setMarket(e.target.value)}>{MARKETS.map((m) => <option key={m}>{m}</option>)}</select></Field>
            <Field label={t.timeframe}><select value={timeframe} onChange={(e) => setTimeframe(e.target.value)}>{['5m', '15m', '1h', '4h', '1d'].map((m) => <option key={m} value={m}>{t.candle[m]}</option>)}</select></Field>
            <Field label={t.direction}><select value={side} onChange={(e) => setSide(e.target.value as Side)}><option value="long">{t.long}</option><option value="short">{t.short}</option></select></Field>
            <Field label={`${t.stop} (%)`}><input inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value.replace(',', '.'))} /></Field>
            <Field label={`${t.target} (%)`}><input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value.replace(',', '.'))} /></Field>
            <Field label={t.cost}><select value={cost} onChange={(e) => setCost(e.target.value)}>{['5', '10', '20', '50'].map((c) => <option key={c} value={c}>{percent(+c / 100, lang, 2)}</option>)}</select></Field>
            <Field label={t.hold}><select value={hold} onChange={(e) => setHold(e.target.value)}>{['1', '2', '5', '10', '30'].map((d) => <option key={d} value={d}>{d} {t.daysUnit}</option>)}</select></Field>
            <Field label={t.days}><select value={days} onChange={(e) => setDays(e.target.value)}>{['7', '30', '60', '90', '180'].map((d) => <option key={d} value={d}>{d} {t.daysUnit}</option>)}</select></Field>
          </div>
          {!valid && <p className="neg">{t.invalid}</p>}
        </fieldset>
        <div className="panel seal">
          <h2>{t.yourRules}</h2>
          <RuleRows rows={[...rows, ...terms]} />
          <p className="dim small">{t.hash}</p>
          <p className="num hash">{hash || '…'}</p>
          {done === undefined ? (
            <>
              <div className="action"><button className={`button ${saved ? 'quiet' : ''}`} disabled={!file} onClick={save}>{saved ? t.fileSaved : t.keepFile}</button><small>{t.keepFileWhy}</small></div>
              <Action label={t.sealNow} busy={t.sealing} hint={t.walletText} disabled={!saved} quiet={!saved} run={seal} />
            </>
          ) : (
            <>
              <h2>{t.nextTitle}</h2>
              <ol className="next">{t.next.map((step) => <li key={step}>{step}</li>)}</ol>
              <div className="action"><a className="button" href={`#/r/${done}`}>{t.openRecord} #{done}</a></div>
              <div className="action"><button className="button quiet" onClick={() => download('tradora-testnet-wallet.json', walletFile())}>{t.walletKey}</button><small>{t.walletKeyWhy}</small></div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
