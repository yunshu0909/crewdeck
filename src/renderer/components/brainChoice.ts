import { claudeName } from '../../shared/model-swap'
import type { BrainId, SwitchOptions, SwitchRoute } from '../../shared/types'

export type Model = SwitchOptions['models'][number]
export type Setting = SwitchOptions['setting']
export const own = '$default'
const names: Record<string, string> = { off: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' }
export const effortName = (x: string) => Object.hasOwn(names, x) ? names[x]! : x

/** 版本按字符串处理，保留 1.0、5.10 这样的精度。 */
export function shortName(m: Pick<Model, 'id' | '名字'>, versions?: Record<string, string>): string {
  const full = versions?.[m.id] ?? m.id
  return claudeName(full) ?? (m.名字 || m.id)
}

export function unknown(m?: Model) {
  return m?.档位 === '没问到' || (m?.确认 === false && m.档位 === undefined)
}

export function fit(m: Model | undefined, want?: string, versions?: Record<string, string>) {
  if (!want || !m) return { effort: '' }
  if (m.思考.includes(want) || unknown(m)) return { effort: want }
  if (!m.思考.length) return { effort: '', note: shortName(m, versions) + ' 自动决定思考等级。' }
  const order = Object.keys(names)
  const effort = order.slice(0, Math.max(0, order.indexOf(want))).reverse().find(x => m.思考.includes(x)) ?? m.思考[0]!
  return { effort, note: shortName(m, versions) + ' 没有「' + effortName(want) + '」这一档，先用「' + effortName(effort) + '」。' }
}

export interface Draft extends SwitchOptions {
  to: BrainId
  model: string
  effort: string
  edited?: boolean
  note?: string
  checking?: boolean
  /** 列表是存着的那份、还在更新：先让换，换的时候会再核一次。 */
  early?: boolean
  error?: string
  guidance?: boolean
  retrySwitch?: boolean
}

export interface Transfer {
  draft: Draft
  request: string
  phase: 'connecting' | 'handover' | 'done' | 'failed' | 'cancelled'
  error?: string
  retry?: boolean
  /** #118：主进程报的这次走哪条路（中间那步的字、右上角的轮数和约几秒）。 */
  路线?: SwitchRoute
}

export function candidate(d: Draft) {
  return d.models.find(m => d.model === own ? m.默认 : m.id === d.model)
}

/** 会用的是单独收费的那家时，它的编号（面板上写着的那句提醒说的就是它）。 */
export function externalOf(d: Draft) {
  const id = candidate(d)?.id
  return (d.to === 'dsh' || d.to === 'claude') && id?.includes('/') ? id : undefined
}

/** 目录只更新仍有效的选择。用户刚点的模型消失时要求重选，不替人确认另一个。 */
export function reconcile(to: BrainId, options: SwitchOptions, edited?: Draft): Draft {
  const { models, setting, versions } = options
  const model = edited?.model ?? setting.模型 ?? own
  const want = edited ? edited.effort : setting.思考
  const selected = models.find(m => model === own ? m.默认 : m.id === model)
  if (!model || (model !== own && !selected)) {
    const note = options.known === false ? '暂时没核实到这个模型，请重选。' : '这个模型已经不在列表里，请重选。'
    return { ...options, to, model: '', effort: want ?? '', note, edited: !!edited }
  }
  const fitted = fit(selected, want, versions)
  return { ...options, to, model, ...fitted, edited: !!edited, note: fitted.note ?? edited?.note }
}

export function settingFor(d: Draft): Setting {
  return { ...(d.model === own ? {} : { 模型: d.model }), ...(d.effort ? { 思考: d.effort } : {}) }
}
