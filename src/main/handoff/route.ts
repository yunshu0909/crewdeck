import { BRAIN_NAMES, type BrainId, type SwitchRoute } from '../../shared/types'
import type { BrainSetting } from '../employees/brain-settings'
import { parsePick } from '../provider/guard'
import { LIST_WAIT, waitConnection, withTimeout } from '../brains/lifecycle'
import type { Brain, BrainInfo } from '../brains/types'
import { noteLoginStatus } from '../brains/login-status'
import { setReady } from '../brains/wait'

// #118 R8：换大脑走哪条路。和 relay.composeHandoff 用同一套「谁能写交接」的判断，界面上的字和实际谁在写对得上。

/** Claude 的第三方使用供应商/模型；DSH 默认也可能选到外部路由。 */
export function externalModel(kind: BrainId, pick: BrainSetting, info?: BrainInfo): string | undefined {
  if (kind === 'claude') return parsePick(pick.模型) ? pick.模型 : undefined
  if (kind !== 'dsh') return undefined
  const models = info?.可选模型
  const defaultModel = models?.find((m) => m.默认)?.id ?? info?.默认模型
  const model = pick.模型 && (!models?.length || models.some((m) => m.id === pick.模型)) ? pick.模型 : defaultModel
  if (model?.includes('/')) return model
  if (!model) return 'dsh/未核实'
  return undefined
}

const canDraft = (kind: BrainId) => kind === 'claude' || kind === 'codex'

/** 旧会话能不能写（有原会话、两边都不走外部模型、旧大脑是 Claude/Codex），新大脑能不能补写。 */
export function handoffWriters(source: { kind: BrainId; session?: string; pick: BrainSetting }, target: { kind: BrainId; external?: string }) {
  return {
    old: !target.external && !!source.session && canDraft(source.kind) && !externalModel(source.kind, source.pick),
    recipient: canDraft(target.kind)
  }
}

/** 中间那步的文字、右上角要用的轮数和「约 X 秒」。fallback：旧大脑没写成，改由新大脑补写（只有这条路半路改名）。 */
export function switchRoute(
  o: { from: BrainId; to: BrainId; short: boolean; old: boolean; recipient: boolean; turns: number; fallback?: boolean },
  typical: (writer: BrainId) => number, 阶段: SwitchRoute['阶段'], now = Date.now()
): SwitchRoute {
  const base = { 阶段, 轮数: o.turns, 起: now }
  const writer = (路线: 1 | 3 | 4, kind: BrainId, 中间: string): SwitchRoute => ({ ...base, 路线, 中间, 写: kind, 约: typical(kind) })
  if (o.short) return { ...base, 路线: 2, 中间: '直接带入对话' }
  if (o.fallback && o.recipient) return writer(3, o.to, `${BRAIN_NAMES[o.to]} 补写交接`)
  if (o.old) return writer(1, o.from, `${BRAIN_NAMES[o.from]} 写交接`)
  if (o.recipient) return writer(4, o.to, `${BRAIN_NAMES[o.to]} 写交接`)
  return { ...base, 路线: 5, 中间: '整理交接摘要' }
}

// 面板选候选大脑时已经起过一次候选、核实过它的默认模型（审核 1-7）：点「切换」时用它判断路线，连上后仍照实复核。
const candidates = new Map<string, BrainInfo>()

/** 记下这位员工刚核实过的候选大脑信息（只用来预判路线，不当成选型）。 */
export function noteCandidate(employee: string, target: BrainId, info: BrainInfo): void {
  candidates.set(`${employee}\n${target}`, info)
}

/** 点「切换」时还没连上新大脑：跟随默认时用刚核实的候选默认判断（DeepSeek 默认可能是第三方）；没核实过照你选的、没选按官方算。 */
export function previewExternal(employee: string, target: BrainId, pick: BrainSetting): string | undefined {
  const known = candidates.get(`${employee}\n${target}`)
  if (target === 'dsh' && !known) return pick.模型?.includes('/') ? pick.模型 : undefined
  return externalModel(target, pick, known)
}

/**
 * 面板用存着的列表就能按切换，所以换之前照刚问到的再核一遍（#156）。对不上就抛错，什么都不变。
 * shown：面板上写着要单独收费的那个，'' 是没写；不是从面板来的（undefined）只看选的模型还在不在。
 * 返回要单独收费的那个，官方是 undefined。
 */
export function confirmSwitch(target: BrainId, model: string | undefined, external: string | undefined,
  list: { models?: Array<{ id: string }>; read: boolean }, shown?: string): string | undefined {
  if (shown !== undefined && (!list.read || !list.models?.length || external === 'dsh/未核实')) {
    throw new Error(`没读到 ${BRAIN_NAMES[target]} 现在能选的模型，先没换，请重试`)
  }
  if (model && list.models?.length && !list.models.some((m) => m.id === model)) throw new Error('这个模型已经不在列表里，请重选')
  if (external && external !== 'dsh/未核实' && shown !== undefined && external !== shown) {
    throw new Error('这个模型由别家单独收费，刚才面板上没写明，先没换；看过提醒再按一次切换')
  }
  return external
}

/** 排队的话真要发给 DeepSeek 前：它实际用的那个（目录里标「确认」的）和排队时记的不是同一家，就先停住。返回实际发给谁。 */
export function sameReceiver(queued: string | undefined, info?: BrainInfo): string {
  const id = info?.可选模型?.find((m) => m.确认)?.id
  const now = id?.includes('/') ? id : 'official'
  if (queued && queued !== now) {
    throw new Error(now === 'official' ? '这句排队时的模型和现在不一样；先停住，没把它发给别家'
      : `现在会发给「${now}」，它由别家单独收费，排队时没写明；先停住，确认后点「发出去」`)
  }
  return now
}

/** 起候选大脑、查登录、DeepSeek/Antigravity 再开空会话拿目录。 */
export async function openSwitchCandidate(candidate: Brain, cwd: string, signal?: AbortSignal): Promise<BrainInfo> {
  const target = candidate.id
  let info = await withTimeout(waitConnection(candidate.open(), signal), 30000, `${BRAIN_NAMES[target]} 30 秒没响应`)
  if (!info.供应商) noteLoginStatus(target, info.登录)
  if (info.登录 === '没登录' && target !== 'claude') throw new Error(`${BRAIN_NAMES[target]} 没登录：先在它那边登录好再换`)
  let probeError: string | undefined
  if (candidate.probe) {
    try {
      await withTimeout(waitConnection(candidate.probe(cwd), signal), LIST_WAIT.ms, '它没回话')
      setReady(candidate, 'session', true) // 空会话已开好，换过去后第一句不再画「准备对话」
      info = await waitConnection(candidate.open(), signal)
    } catch (err) {
      if (signal?.aborted) throw err
      probeError = (err as Error).message
    }
  }
  if (candidate.probe && !info.供应商) noteLoginStatus(target, info.登录)
  if (target === 'agy' && info.登录 === '没登录') throw new Error('Antigravity 没登录：在终端里运行一次 agy，用 Google 账号登录，好了再换')
  if (target === 'agy' && !info.目录已加载) throw new Error(`Antigravity 开会话没成，没换：${probeError ?? '它没回话'}，请稍后再试`)
  return info
}
