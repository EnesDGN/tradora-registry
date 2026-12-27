import type { ReactNode } from 'react'
import { TESTNET } from '../lib/config.ts'
import type { Record, Status } from '../lib/types.ts'
import { day, inR, short } from './format.ts'
import { useT } from './i18n.ts'

export function Pending({ failed, empty, retry }: { failed: boolean; empty?: string; retry: () => void }) {
  const { t } = useT()
  if (failed) return <p className="empty">{t.loadFailed} <button className="link" onClick={retry}>{t.retry}</button></p>
  return <p className="empty">{empty ?? t.loading}</p>
}

export function StatusTag({ status }: { status: Status }) {
  const { t } = useT()
  return <span className={`tag ${status}`}>{t[status]}</span>
}

export function Amount({ r, digits }: { r: number; digits?: number }) {
  const { lang } = useT()
  return <span className={`num ${r > 0 ? 'pos' : r < 0 ? 'neg' : ''}`}>{inR(r, lang, digits)}</span>
}

export function ResultLine({ record }: { record: Record }) {
  const { t } = useT()
  return (
    <p className="result-line">
      {record.score.trades ? <Amount r={record.score.netR} /> : <b>{t.noResult}</b>}
      <span>{t.closedTrades}: <b className="num">{record.score.trades}</b></span>
      <span>{t.liveExample}</span>
    </p>
  )
}

export function RecordRow({ record }: { record: Record }) {
  const { t, lang } = useT()
  const { score, terms } = record
  return (
    <a className="row" href={`#/r/${record.id}`}>
      <span className="row-name"><b>{terms.asset}</b> <span className="dim">#{record.id}</span></span>
      <StatusTag status={record.status} />
      <span className="dim row-date">{t.registered} {day(record.registeredAt, lang)}</span>
      <span className="row-trades"><b className="num">{score.trades}</b> <span className="dim">{t.closedTrades.toLocaleLowerCase(lang)}</span></span>
      {score.trades ? <Amount r={score.netR} /> : <span className="num dim">–</span>}
    </a>
  )
}

export function AddressLink({ address }: { address: string }) {
  return <a className="num" href={`${TESTNET.explorer}/account/${address}`} target="_blank" rel="noreferrer">{short(address)}</a>
}

export function Field({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  return <label className="field"><span>{label}</span>{children}{note && <small>{note}</small>}</label>
}
