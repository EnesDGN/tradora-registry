import { Fragment, useState, type ReactNode } from 'react'
import { checkArithmetic, replay, tradeResult, type ReplayLine } from '../../lib/check.ts'
import { MAX_TICKS, TESTNET, TICK } from '../../lib/config.ts'
import { fetchCandles, TIMEFRAMES } from '../../lib/market.ts'
import { parseRulesFile, readStrategy, rulesHash } from '../../lib/rulesfile.ts'
import { averageRange, SMALL_SAMPLE } from '../../lib/stats.ts'
import type { Position, Record } from '../../lib/types.ts'
import { CurveChart, PriceChart } from '../chart.tsx'
import { loadRecord, reader, useLoad, type RecordView } from '../data.ts'
import { day, duration, inR, moment, money, percent, short } from '../format.ts'
import { explain } from '../explain.ts'
import { useT } from '../i18n.ts'
import { AddressLink, Amount, Field, Pending, StatusTag } from '../parts.tsx'
import { signedRegistry, walletAddress } from '../wallet.ts'

export function RecordPage({ id }: { id: number }) {
  const { t, lang } = useT()
  const view = useLoad(() => loadRecord(id), [id], 60)
  const known = Number.isInteger(id) && id > 0
  if (!view.data) {
    return <section className="wrap page"><a className="back" href="#/">{t.back}</a><Pending failed={known && view.failed} empty={known ? undefined : t.notFound} retry={view.reload} /></section>
  }
  const { record, trades, live } = view.data
  const { score, terms } = record
  const mine = walletAddress()

  return (
    <section className="wrap page">
      <a className="back" href="#/">{t.back}</a>
      <div className="title">
        <h1>{terms.asset} · {t.record} #{record.id}</h1>
        <StatusTag status={record.status} />
      </div>
      <p className="dim">
        {t.registered} {moment(record.registeredAt, lang)}. {record.finishedAt ? `${t.ended} ${day(record.finishedAt, lang)}` : `${t.ends} ${day(terms.endsAt, lang)}`}.{' '}
        {t.owner}: <a className="num" href={`#/t/${record.owner}`}>{short(record.owner)}</a>
      </p>

      <dl className="figures">
        <div className="main-figure"><dt>{t.netResult}</dt><dd><Amount r={score.netR} /></dd></div>
        <div><dt>{t.closedTrades}</dt><dd className="num">{score.trades}</dd></div>
        <div><dt>{t.winRate}</dt><dd className="num">{score.trades ? percent((score.wins / score.trades) * 100, lang, 0) : '–'}</dd></div>
        <div><dt>{t.maxDrawdown}</dt><dd className="num">{inR(-score.maxDrawdownR, lang)}</dd></div>
        <div><dt>{t.unverified}</dt><dd className="num">{score.unverified}</dd></div>
      </dl>
      <Meaning view={view.data} />

      <div className="panel">
        <h2>{t.chartTitle}</h2>
        <PriceChart {...view.data} height={300} />
      </div>

      <div className="two">
        <div className="panel"><h2>{t.live}</h2><LiveTrade record={record} live={live} reload={view.reload} /></div>
        <div className="panel">
          <h2>{t.curveTitle}</h2>
          {trades.length ? <CurveChart trades={trades} height={live ? 215 : 150} /> : <p className="empty">{t.noTrades}</p>}
        </div>
      </div>

      {mine === record.operator && record.status === 'running' && <Operator record={record} live={live} reload={view.reload} />}

      <Checks view={view.data} />
      <TradeTable view={view.data} />

      <div className="two">
        <RulesPanel record={record} mine={mine === record.owner} reload={view.reload} />
        <div className="panel">
          <h2>{t.terms}</h2>
          <dl className="terms">
            <dt>{t.cost}</dt><dd>{percent(terms.costBps / 100, lang, 2)}</dd>
            <dt>{t.stopRange}</dt><dd>{terms.minStopBps === terms.maxStopBps ? percent(terms.minStopBps / 100, lang, 2) : `${percent(terms.minStopBps / 100, lang, 2)} – ${percent(terms.maxStopBps / 100, lang, 2)}`}</dd>
            <dt>{t.hold}</dt><dd>{duration(terms.maxHold, t.hours, t.daysUnit)}</dd>
            <dt>{t.ends}</dt><dd>{moment(terms.endsAt, lang)}</dd>
            <dt>{t.operator}</dt><dd><AddressLink address={record.operator} /></dd>
            <dt>{t.hash}</dt><dd className="num hash">{terms.rulesHash}</dd>
          </dl>
          {mine === record.owner && record.status === 'running' && !live && (
            <Action label={t.stopTest} hint={t.stopHint} quiet run={async () => { await (await signedRegistry()).finish(record.id); view.reload() }} />
          )}
        </div>
      </div>
    </section>
  )
}

/** Says in words how much the numbers above are worth. */
function Meaning({ view }: { view: RecordView }) {
  const { t, lang } = useT()
  const { trades } = view
  const range = trades.length >= SMALL_SAMPLE ? averageRange(trades) : null
  return (
    <p className="meaning">
      {trades.length < SMALL_SAMPLE && <>{t.smallSample(trades.length)} </>}
      {range && <>{t.range(inR(range.low, lang), inR(range.high, lang))} {range.low <= 0 && range.high >= 0 && `${t.rangeZero} `}</>}
      <span className="dim">{t.rExplain}</span>
    </p>
  )
}

function LiveTrade({ record, live, reload }: { record: Record; live: Position | null; reload: () => void }) {
  const { t, lang } = useT()
  const price = useLoad(() => reader.oraclePrice(record.terms.asset), [record.id], 60)
  if (!live) return <p className="empty">{t.noTrade}</p>
  const newest = price.data?.at ?? 0
  const waiting = Math.max(0, Math.floor((newest - live.cursor) / TICK) + 1)
  const now = price.data && live.entry
    ? tradeResult({ side: live.side, entry: live.entry, exit: price.data.price, stopBps: live.stopBps, reason: 'signal' }, record.terms.costBps)
    : null
  return (
    <>
      <p className="live-line"><span className="side">{t[live.side]}</span> #{live.no} <span className="dim">{t[live.phase]}</span></p>
      <dl className="terms">
        <dt>{t.signal}</dt><dd>{moment(live.signalAt, lang)}</dd>
        {live.entry > 0 && <><dt>{t.entryPrice}</dt><dd className="num">{money(live.entry, lang)}</dd></>}
        <dt>{t.stop}</dt><dd>{percent(live.stopBps / 100, lang, 2)}</dd>
        {live.targetBps > 0 && <><dt>{t.target}</dt><dd>{percent(live.targetBps / 100, lang, 2)}</dd></>}
        {now !== null && <><dt>{t.now}</dt><dd><span className="num">{money(price.data!.price, lang)}</span> <Amount r={now} /></dd></>}
      </dl>
      {waiting > 0 && (
        <Action label={t.checkNow} busy={t.checking} hint={`${t.waiting(waiting)} ${t.checkHint}`} quiet
          run={async () => { await (await signedRegistry()).advance(record.id, MAX_TICKS); reload(); price.reload() }} />
      )}
    </>
  )
}

function Operator({ record, live, reload }: { record: Record; live: Position | null; reload: () => void }) {
  const { t } = useT()
  const [stop, setStop] = useState('2')
  const [target, setTarget] = useState('4')
  const send = (side: 'long' | 'short') => async () => {
    await (await signedRegistry()).open(record.id, side, Math.round(+stop * 100), Math.round(+target * 100))
    reload()
  }
  return (
    <div className="panel">
      <h2>{t.operatorPanel}</h2>
      <p className="dim">{t.operatorHint}</p>
      {live ? (
        !live.exitSignalAt && <Action label={t.sendExit} run={async () => { await (await signedRegistry()).close(record.id); reload() }} />
      ) : (
        <div className="form-row">
          <Field label={`${t.stopDistance} (%)`}><input inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value.replace(',', '.'))} /></Field>
          <Field label={`${t.targetDistance} (%)`}><input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value.replace(',', '.'))} /></Field>
          <Action label={t.sendLong} run={send('long')} />
          <Action label={t.sendShort} run={send('short')} quiet />
        </div>
      )}
    </div>
  )
}

interface CheckResult {
  math: string[]
  hash?: boolean
  wrongMarket?: string
  lines?: ReplayLine[]
  replayError?: string
}

function Checks({ view }: { view: RecordView }) {
  const { t, lang } = useT()
  const [result, setResult] = useState<CheckResult>()
  const { record, trades, live } = view
  const run = async () => {
    const out: CheckResult = { math: checkArithmetic(record, trades) }
    const rules = await reader.rules(record.id)
    if (rules) {
      out.hash = (await rulesHash(rules)) === record.terms.rulesHash
      try {
        const strategy = readStrategy(rules.text)
        if (strategy.market !== record.terms.asset) out.wrongMarket = strategy.market
        const from = record.registeredAt - 500 * TIMEFRAMES[strategy.timeframe]
        if (!out.wrongMarket) out.lines = replay(strategy, record, trades, live, await fetchCandles(strategy.market, strategy.timeframe, from))
      } catch (error) {
        out.replayError = (error as Error).message
      }
    }
    setResult(out)
  }
  const count = (verdict: ReplayLine['verdict']) => result?.lines?.filter((l) => l.verdict === verdict).length ?? 0
  const clean = count('missing') + count('extra') === 0
  return (
    <div className="panel checks">
      <div><h2>{t.verifyTitle}</h2><p className="dim">{t.verifyText}</p></div>
      {!result ? <Action label={t.verifyRun} run={run} /> : (
        <ul className="check-list">
          <Check good={result.math.length === 0} title={t.verifyMath} text={result.math.length ? result.math.join('. ') : t.verifyMathOk(trades.length)} />
          {result.hash === undefined ? <Check title={t.rulesPrivate} text={t.rulesPrivateText} /> : (
            <>
              <Check good={result.hash} title={t.verifyHash} text={result.hash ? t.verifyHashOk : t.verifyHashBad} />
              {result.wrongMarket ? <Check good={false} title={t.verifyReplay} text={t.wrongMarket(result.wrongMarket, record.terms.asset)} /> : result.lines ? (
                <Check good={clean} title={t.verifyReplay} text={result.lines.length ? t.replayResult(count('matched'), count('missing'), count('extra')) : t.replayNone}>
                  {!clean && <ul className="plain">{result.lines.flatMap((l) => l.verdict === 'matched' ? [] : [<li key={`${l.at}${l.signal}`}>{moment(l.at, lang)}: {t.replayWord[l.verdict][l.signal]}</li>]).slice(0, 12)}</ul>}
                </Check>
              ) : <Check title={t.replayFailed} text={result.replayError ?? ''} />}
            </>
          )}
        </ul>
      )}
    </div>
  )
}

function Check({ good, title, text, children }: { good?: boolean; title: string; text: string; children?: ReactNode }) {
  return (
    <li className={good === undefined ? 'open' : good ? 'good' : 'bad'}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="9" />
        <path d={good === undefined ? 'M6 10h8' : good ? 'M6 10.5l3 3 5.5-6.5' : 'M7 7l6 6M13 7l-6 6'} />
      </svg>
      <div><b>{title}</b><p>{text}</p>{children}</div>
    </li>
  )
}

function TradeTable({ view: { trades } }: { view: RecordView }) {
  const { t, lang } = useT()
  const [all, setAll] = useState(false)
  if (!trades.length) return null
  const newest = [...trades].reverse()
  return (
    <div className="panel">
      <h2>{t.trades}</h2>
      <div className="scroll">
        <table>
          <thead><tr><th className="wide">#</th><th>{t.side}</th><th>{t.signal}</th><th className="right wide">{t.entryPrice}</th><th className="right wide">{t.exitPrice}</th><th>{t.why}</th><th className="right">{t.result}</th></tr></thead>
          <tbody>
            {newest.slice(0, all ? undefined : 15).map((tr) => (
              <tr key={tr.no}>
                <td className="num dim wide">{tr.no}</td>
                <td><span className="side">{t[tr.side]}</span></td>
                <td>{moment(tr.signalAt, lang)}</td>
                <td className="right num wide">{tr.entry ? money(tr.entry, lang) : '–'}</td>
                <td className="right num wide">{tr.exit ? money(tr.exit, lang) : '–'}</td>
                <td>{t.reasons[tr.reason]}</td>
                <td className="right"><Amount r={tr.r} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!all && trades.length > 15 && <button className="link" onClick={() => setAll(true)}>{t.showAll(trades.length)}</button>}
    </div>
  )
}

function RulesPanel({ record, mine, reload }: { record: Record; mine: boolean; reload: () => void }) {
  const { t, lang } = useT()
  const rules = useLoad(() => reader.rules(record.id), [record.id, record.revealed])
  const [match, setMatch] = useState<boolean>()
  const [file, setFile] = useState<{ salt: string; text: string }>()
  const choose = async (chosen?: File) => {
    if (!chosen) return
    try {
      const parsed = parseRulesFile(await chosen.text())
      setFile(parsed)
      setMatch((await rulesHash(parsed)) === record.terms.rulesHash)
    } catch {
      setMatch(false)
    }
  }
  let rows: [string, string][] = []
  try {
    if (rules.data) rows = explain(readStrategy(rules.data.text), t, lang)
  } catch {
    // Not in the known format: the raw text below is all there is to show.
  }
  return (
    <div className="panel">
      <h2>{t.rulesTitle}</h2>
      {rules.data ? (rows.length ? <RuleRows rows={rows} /> : <p className="num hash">{rules.data.text}</p>) : (
        <>
          <p><b>{t.rulesPrivate}.</b> {t.rulesPrivateText}</p>
          <label className="file">{t.haveFile}<input type="file" accept="application/json,.json" onChange={(e) => choose(e.target.files?.[0])} /></label>
          {match !== undefined && <p className={match ? 'pos' : 'neg'}>{match ? t.fileMatch : t.fileNoMatch}</p>}
          {match && mine && file && (
            <Action label={t.publish} hint={t.publishHint} run={async () => { await (await signedRegistry()).reveal(record.id, file.salt, file.text); reload() }} />
          )}
        </>
      )}
      <p className="dim small"><a href={`${TESTNET.explorer}/contract/${TESTNET.registry}`} target="_blank" rel="noreferrer">{t.source}</a></p>
    </div>
  )
}

export function RuleRows({ rows }: { rows: [string, string][] }) {
  return <dl className="terms rules">{rows.map(([label, text]) => <Fragment key={label}><dt>{label}</dt><dd>{text}</dd></Fragment>)}</dl>
}

export function Action(props: { label: string; run: () => Promise<unknown>; busy?: string; hint?: string; quiet?: boolean; disabled?: boolean }) {
  const { t } = useT()
  const [state, setState] = useState<'idle' | 'busy' | string>('idle')
  const go = async () => {
    setState('busy')
    try {
      await props.run()
      setState('idle')
    } catch (error) {
      console.error(error)
      setState(`${t.failed} ${String((error as Error).message ?? error).split('\n')[0].slice(0, 160)}`)
    }
  }
  return (
    <div className="action">
      <button className={`button ${props.quiet ? 'quiet' : ''}`} disabled={state === 'busy' || props.disabled} onClick={go}>
        {state === 'busy' ? props.busy ?? `${props.label}…` : props.label}
      </button>
      {props.hint && <small>{props.hint}</small>}
      {state !== 'idle' && state !== 'busy' && <small className="neg" role="alert">{state}</small>}
    </div>
  )
}
