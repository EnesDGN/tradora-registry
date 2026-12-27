import { claimProblems } from './claim.ts'
import { TIMEFRAMES } from './market.ts'
import { unknownFields, unsupported, type Strategy } from './rules.ts'

/** The file a trader keeps. Without it nobody, the trader included, can show which rules were registered. */
export interface RulesFile {
  format: 'tradora-rules/1'
  /** 32 random bytes in hex. Stops others from guessing common rules by hashing them. */
  salt: string
  /** The exact text behind the hash. */
  text: string
}

export function makeRulesFile(strategy: Strategy): RulesFile {
  const problems = [...unsupported(strategy.rules), ...(strategy.backtest === undefined ? [] : claimProblems(strategy.backtest))]
  if (problems.length) throw new Error(`Unsupported rules: ${problems.join('; ')}`)
  const salt = crypto.getRandomValues(new Uint8Array(32))
  return { format: 'tradora-rules/1', salt: toHex(salt), text: JSON.stringify(strategy) }
}

/** `sha256(salt || text)`, the same calculation as in the contract. */
export async function rulesHash(file: Pick<RulesFile, 'salt' | 'text'>): Promise<string> {
  const salt = Uint8Array.from(file.salt.match(/../g) ?? [], (h) => parseInt(h, 16))
  const text = new TextEncoder().encode(file.text)
  const all = new Uint8Array(salt.length + text.length)
  all.set(salt)
  all.set(text, salt.length)
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', all)))
}

/** Reads a rules text that may come from a stranger. Refuses everything the replay could not run exactly as written. */
export function readStrategy(text: string): Strategy {
  const strategy = JSON.parse(text) as Strategy
  if (typeof strategy?.rules !== 'object' || strategy.rules === null) throw new Error('This is not a Tradora rules text')
  const problems = unknownFields(strategy, ['market', 'timeframe', 'candles', 'description', 'rules', 'backtest'])
  if (typeof strategy.market !== 'string' || !strategy.market) problems.push('market')
  if (typeof strategy.timeframe !== 'string' || !Object.hasOwn(TIMEFRAMES, strategy.timeframe)) problems.push('timeframe')
  if (strategy.candles !== 'hyperliquid') problems.push('candles')
  problems.push(...unsupported(strategy.rules))
  if (strategy.backtest !== undefined) problems.push(...claimProblems(strategy.backtest))
  if (problems.length) throw new Error(`Unsupported rules: ${problems.join('; ')}`)
  return strategy
}

export function parseRulesFile(json: string): RulesFile {
  const file = JSON.parse(json) as RulesFile
  if (file?.format !== 'tradora-rules/1' || !/^[0-9a-f]{64}$/.test(file.salt) || typeof file.text !== 'string')
    throw new Error('This is not a Tradora rules file')
  return file
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
