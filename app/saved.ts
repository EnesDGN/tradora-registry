import type { RulesFile } from '../lib/rulesfile.ts'

/** Rules sealed from this browser, so that their owner sees them on the record page while they are still private. */
const key = (hash: string) => `tradora-registry-rules-${hash}`

export const keepRules = (hash: string, file: RulesFile) => localStorage.setItem(key(hash), JSON.stringify(file))

export function keptRules(hash: string): RulesFile | null {
  const found = localStorage.getItem(key(hash))
  return found ? (JSON.parse(found) as RulesFile) : null
}

export function download(name: string, text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
