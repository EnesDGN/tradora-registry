import { reader, useLoad } from '../data.ts'
import { useT } from '../i18n.ts'
import { AddressLink, Pending, RecordRow } from '../parts.tsx'

export function TraderPage({ address }: { address: string }) {
  const { t } = useT()
  const view = useLoad(async () => {
    const [profile, all] = await Promise.all([reader.profile(address), reader.allRecords()])
    return { profile, records: all.filter((r) => r.owner === address) }
  }, [address])
  return (
    <section className="wrap page">
      <a className="back" href="#/">{t.back}</a>
      <h1>{t.profileOf} <AddressLink address={address} /></h1>
      {view.data ? (
        <>
          <p className="lead">{t.profileText(view.data.profile.registered, view.data.profile.stoppedEarly)}</p>
          <p className="dim">{t.profileWhy}</p>
          <div className="rows">{[...view.data.records].reverse().map((r) => <RecordRow key={r.id} record={r} />)}</div>
        </>
      ) : <Pending failed={view.failed} retry={view.reload} />}
    </section>
  )
}
