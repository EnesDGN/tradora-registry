import '@fontsource-variable/instrument-sans'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import './ui.css'
import { Component, StrictMode, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { SOURCE_URL, TESTNET } from '../lib/config.ts'
import { firstLang, LangContext, TEXTS, type Lang } from './i18n.ts'
import { HomePage } from './pages/home.tsx'
import { NewPage } from './pages/new.tsx'
import { RecordPage } from './pages/record.tsx'
import { TraderPage } from './pages/trader.tsx'

function useRoute(): string[] {
  const read = () => location.hash.replace(/^#\/?/, '').split('/')
  const [route, setRoute] = useState(read)
  useEffect(() => {
    const change = () => {
      setRoute(read())
      window.scrollTo(0, 0)
    }
    addEventListener('hashchange', change)
    return () => removeEventListener('hashchange', change)
  }, [])
  return route
}

class Guard extends Component<{ children: ReactNode; message: string }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  render = () => (this.state.failed ? <p className="wrap empty">{this.props.message}</p> : this.props.children)
}

function App() {
  const [lang, setLang] = useState<Lang>(firstLang)
  const [page, arg] = useRoute()
  const t = TEXTS[lang]
  useEffect(() => {
    document.documentElement.lang = lang
    localStorage.setItem('lang', lang)
  }, [lang])

  let view = <HomePage />
  if (page === 'r') view = <RecordPage key={arg} id={Number(arg)} />
  if (page === 'new') view = <NewPage />
  if (page === 't') view = <TraderPage key={arg} address={arg} />

  return (
    <LangContext value={lang}>
      <header className="wrap top">
        <a href="#/" className="logo"><img src="./logo-mark.svg" alt="" width="28" height="28" /><span>Tradora <b>{lang === 'tr' ? 'Sicil' : 'Registry'}</b></span></a>
        <span className="chip">{t.network}</span>
        <nav>
          <a href="#/new" className="nav-new">{t.register}</a>
          <button className="lang" onClick={() => setLang(lang === 'tr' ? 'en' : 'tr')}>{lang === 'tr' ? 'English' : 'Türkçe'}</button>
        </nav>
      </header>
      <main><Guard key={location.hash} message={t.loadFailed}>{view}</Guard></main>
      <footer>
        <div className="wrap">
          <p>{t.footer}<br />{t.paperOnly}</p>
          <p className="links">
            {SOURCE_URL && <a href={SOURCE_URL} target="_blank" rel="noreferrer">{t.code}</a>}
            <a href="https://reflector.network" target="_blank" rel="noreferrer">{t.prices}</a>
            <a href={`${TESTNET.explorer}/contract/${TESTNET.registry}`} target="_blank" rel="noreferrer">{t.source}</a>
          </p>
        </div>
      </footer>
    </LangContext>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
