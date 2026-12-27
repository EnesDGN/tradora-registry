import type { Condition, Operand, Strategy } from '../lib/rules.ts'
import type { Side } from '../lib/types.ts'
import { percent } from './format.ts'
import type { Lang, Texts } from './i18n.ts'

/**
 * Puts the rules themselves into words. The free description in a rules file is never shown as the rules: its author
 * can write anything there.
 */
export function explain(strategy: Pick<Strategy, 'market' | 'timeframe' | 'rules'>, t: Texts, lang: Lang): [string, string][] {
  const { rules } = strategy
  const w = t.words
  const operand = (o: Operand): string => {
    switch (o.type) {
      case 'CONSTANT': return o.value.toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-GB', { maximumFractionDigits: 8 })
      case 'PRICE': return w[o.field]
      case 'INDICATOR': return `${o.name}(${o.period})`
      case 'STRUCTURE_SIGNAL': return w[o.name](o.period)
    }
  }
  const condition = (c: Condition) => w.compare[c.operator](operand(c.left_operand), operand(c.right_operand))
  const join = (list: Condition[], word: string) => list.map(condition).join(` ${word} `)
  const side: Side = rules.side
  const rows: [string, string][] = [
    [t.market, `${strategy.market}, ${t.candle[strategy.timeframe] ?? strategy.timeframe}`],
    [t.direction, t[side]],
    [w.entry, join(rules.entry_conditions, rules.entry_logic === 'AND' ? w.and : w.or)],
    [t.stop, rules.stop_loss.type === 'percent' ? percent(rules.stop_loss.value, lang, 2) : `${rules.stop_loss.value} ATR`],
    [t.target, rules.take_profit.type === 'percent' ? percent(rules.take_profit.value, lang, 2) : w.timesStop(rules.take_profit.value)],
  ]
  if (rules.exit_conditions?.length) rows.splice(3, 0, [w.exit, join(rules.exit_conditions, w.or)])
  return rows
}
