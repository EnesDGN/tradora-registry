import type { Lang } from './i18n.ts'

const locale = (lang: Lang) => (lang === 'tr' ? 'tr-TR' : 'en-GB')

export const day = (s: number, lang: Lang) => new Date(s * 1000).toLocaleDateString(locale(lang), { day: 'numeric', month: 'short', year: 'numeric' })
export const moment = (s: number, lang: Lang) =>
  new Date(s * 1000).toLocaleString(locale(lang), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
export const inR = (r: number, lang: Lang, digits = 2) =>
  `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toLocaleString(locale(lang), { minimumFractionDigits: digits, maximumFractionDigits: digits })}R`
export const percent = (value: number, lang: Lang, digits = 1) => {
  const text = value.toLocaleString(locale(lang), { maximumFractionDigits: digits })
  return lang === 'tr' ? `% ${text}` : `${text} %`
}
export const money = (value: number, lang: Lang) => {
  const digits = value >= 1000 ? 0 : value >= 10 ? 2 : 4
  return value.toLocaleString(locale(lang), { minimumFractionDigits: digits, maximumFractionDigits: digits })
}
export const duration = (seconds: number, hours: string, days: string) =>
  seconds % 86_400 === 0 ? `${seconds / 86_400} ${days}` : `${Math.round(seconds / 360) / 10} ${hours}`
export const short = (address: string) => `${address.slice(0, 5)}…${address.slice(-5)}`
