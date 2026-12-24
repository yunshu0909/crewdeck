import path from 'node:path'
import { maskKeys } from '../api-keys/mask'
import type { TaskTarget } from './target'

/** 收稿时认老板在保密题里填过的字。clean：把认得的都遮掉（长短都算，分身连本人的一起认）。 */
export interface DraftGuard {
  clean: (text: string) => string
  /** 员工的工作目录：写到它不算带出去，目录名碰巧一样时不误拦。 */
  work?: string
  /** 大脑自己报过的模型、思考等级：碰巧一样时不误拦。 */
  known?: (name: string) => boolean
}

/** 会原样存进台账、交给帮手或拿来跑的栏。只给人看的（进度、结果、题面）打码后照收，不在这里拦；「帮手」只用来查名单，不存。 */
const FIELDS: Record<string, readonly string[]> = {
  派出: ['标题', '交代', '目录', '模型', '思考'],
  接着说: ['内容'],
  跑命令: ['种类', '标题', '命令', '目录']
}

/** 存过的 API 密钥不在这里管，照旧由各自那一道打码或退回。 */
export function carries(text: string, { clean, work }: DraftGuard): boolean {
  const home = work && path.resolve(work).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rest = home && home !== '/' ? text.replace(new RegExp(`${home}(?![\\p{L}\\p{N}._-])`, 'gu'), (dir, at: number) => {
    // 前面还连着别的路径或网址，就是另一个地方，不能当工作目录放过去；「改/路径」「目录:/路径」照样算工作目录
    const before = /[^\s"'`=，。；：、,;（）()「」]*$/.exec(text.slice(Math.max(0, at - 300), at))![0]
    return before.includes('/') || /[\w.~-]$/.test(before) ? dir : '\n'
  }) : text
  return clean(rest) !== maskKeys(rest)
}

/** 哪一栏带着；没有就是 undefined。改成打码再派会把交代、命令改坏，所以整份退回。 */
export function leakedField(draft: Record<string, unknown>, guard: DraftGuard): string | undefined {
  return (FIELDS[String(draft.操作)] ?? []).find((name) => {
    const text = draft[name]
    if (typeof text !== 'string' || !carries(text, guard)) return false
    return !((name === '模型' || name === '思考') && guard.known?.(text))
  })
}

/** 'reference'：文件位置；'原话'：要照样发给大脑的，短的不碰。 */
export type ScrubMode = 'reference' | '原话'
export interface ScrubHooks {
  /** 用这位员工认得的保密值打一遍码。 */
  scrub?: (employee: string, text: string, mode?: ScrubMode) => string
  knownModel?: (name: string) => boolean
}

/** 分身派活时，本人答过的也认。 */
export function cleanFor({ scrub }: ScrubHooks, { employee, ownerId }: TaskTarget, text: string, mode?: ScrubMode): string {
  if (!scrub) return maskKeys(text, mode === 'reference' ? mode : undefined)
  for (const who of [employee, ownerId]) if (who) text = scrub(who, text, mode)
  return text
}

export const guardFor = (hooks: ScrubHooks, target: TaskTarget): DraftGuard => ({
  clean: (text) => cleanFor(hooks, target, text), work: target.work, known: hooks.knownModel
})
