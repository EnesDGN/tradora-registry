import { TESTNET } from '../../lib/config.ts'
import type { Record } from '../../lib/types.ts'
import { PriceChart } from '../chart.tsx'
import { loadRecord, reader, useLoad } from '../data.ts'
import { useT } from '../i18n.ts'
import { Pending, RecordRow, ResultLine, StatusTag } from '../parts.tsx'

/** A fixed record, good or bad. Picking the best one here would be the very thing this project is against. */
const pickExample = (records: Record[]) => records.find((r) => r.id === TESTNET.showcase) ?? records[0]

export function HomePage() {
  const { t } = useT()
  const list = useLoad(() => reader.allRecords(), [], 60)
  const example = list.data && pickExample(list.data)
  const view = useLoad(async () => (example ? loadRecord(example.id) : undefined), [example?.id, example?.score.trades])

  return (
    <>
      <section className="wrap hero">
        <div>
          <h1>{t.heroTitle}</h1>
          <p className="lead">{t.heroText}</p>
          <div className="actions">
            <a href="#/new" className="button">{t.register}</a>
            <a href="#/" className="button quiet" onClick={(e) => { e.preventDefault(); document.getElementById('records')?.scrollIntoView({ behavior: 'smooth' }) }}>{t.seeRecords}</a>
          </div>
        </div>
        <a className="panel example" href={example ? `#/r/${example.id}` : '#/new'}>
          {view.data ? (
            <>
              <div className="panel-head">
                <strong>{view.data.record.terms.asset} · {t.record} #{view.data.record.id}</strong>
                <StatusTag status={view.data.record.status} />
              </div>
              <PriceChart {...view.data} height={250} />
              <ResultLine record={view.data.record} />
            </>
          ) : (
            <Pending failed={list.failed || view.failed} empty={list.data?.length === 0 ? t.noRecords : undefined} retry={list.reload} />
          )}
        </a>
      </section>

      <section className="wrap" id="records">
        <h2>{t.records}</h2>
        {list.data?.length ? (
          <div className="rows">{[...list.data].reverse().map((r) => <RecordRow key={r.id} record={r} />)}</div>
        ) : (
          <Pending failed={list.failed} empty={list.data ? t.noRecords : undefined} retry={list.reload} />
        )}
      </section>

      <section className="band">
        <div className="wrap">
          <h2>{t.howTitle}</h2>
          <ol className="steps">{t.how.map(([title, text]) => <li key={title}><h3>{title}</h3><p>{text}</p></li>)}</ol>
        </div>
      </section>

      <section className="wrap limits">
        <h2>{t.limitsTitle}</h2>
        <ul>{t.limits.map((text) => <li key={text}>{text}</li>)}</ul>
      </section>
    </>
  )
}
