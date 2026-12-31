import type { BrainId, MessageChoice } from '../../shared/types'
import type { AttachFile } from './attach'
import type { BrainSetting } from '../employees/brain-settings'
import type { HandoffRequest } from '../handoff/official'
import type { WakeStep } from './wait'

// 大脑接头共用的约定：接头把各家自己的格式翻成这几种，带话的只认这几种。

export interface BrainInfo {
  脑: BrainId
  /** 起的是哪份程序（找到的位置）。 */
  程序: string
  版本: string
  /** 「ChatGPT 订阅（pro）」「钥匙」「没登录」「不知道」 */
  登录: string
  计费: '订阅' | '按量扣钱' | '账号额度' | '不知道'
  /** 走账号额度时，它这次报的额度档名（Antigravity 报的；没报就不写）。 */
  额度档?: string
  /** 实际在用的供应商显示名（官方不写）。 */
  供应商?: string
  /** DSH 的供应商目录回来了没有（没回来时先别报「用不了已选的设置」）。 */
  目录已加载?: boolean
  /** 实际在用的模型（开会话后才知道；不知道就不写）。 */
  模型?: string
  /** 模型被安全检查自动换掉了：从你选的那个换到哪个（自己换的不写）。 */
  换过?: { 从: string; 到: string }
  /** 实际在用的思考档位（开会话后才知道；不知道就不写）。 */
  思考?: string
  /** 不给员工单独指定时，用哪个模型。 */
  默认模型?: string
  /** 能选的模型和各自的思考等级（Codex 从它自己那里列；别的家用固定名单，不写）。
   *  档位：问过 DSH 这个模型支持哪些档位没有——'有' 列得出、'无' 它说没有、'没问到' 问失败；不问的家不写。 */
  可选模型?: Array<{ id: string; 名字: string; 组?: string; 组id?: string; 思考: string[]; 档位?: '有' | '无' | '没问到'; 确认?: boolean; 默认?: boolean }>
}

export interface AskQuestion {
  id: string
  标题: string
  问题: string
  选项: string[]
  /** 每个选项的说明（和选项一一对应，没有就是空字）。 */
  说明?: string[]
  可自填: boolean
  /** 能选几个（Claude Code 会这样问）。 */
  多选?: boolean
  /** 它标了「保密」：输入框不显示字，记录里只写「答了（保密）」。 */
  保密?: boolean
}

export interface AskDetail {
  种类: '命令' | '改文件' | '读文件' | '选择题' | '看不清'
  命令?: string
  目录?: string
  理由?: string
  /** 大脑自己的安全检查为什么停下来问（「理由」是员工写的用途，两样分开）。 */
  问你的原因?: string
  /** 要访问的网络地址（它申请联网时）。 */
  网络?: string
  /** 它顺带要的额外权限（原样列出）。 */
  额外权限?: string
  文件?: Array<{ 路径: string; 改法: string; 差异?: string; 差异截断?: boolean }>
  问题?: AskQuestion[]
  /** 大脑给的回答里有没有「只这一次允许」；没有就只能拒绝。 */
  可允许?: boolean
}

export type AskAnswer = { 允许: boolean } | { 回答: Record<string, string> }

export type StepKind = '命令' | '读文件' | '改文件' | '其他'
export type DshJobChange = { id: string; state: 'background' | 'finished' }

export type BrainEvent =
  /** 开会话、起进程之后才知道的信息（实际在用的模型）。 */
  | { t: 'info'; info: BrainInfo }
  /** 整段对话被它自己的安全检查换成了别的模型。 */
  | { t: 'model-swap'; 从: string; 到: string }
  | { t: 'delta'; itemId: string; text: string; replace?: boolean }
  | { t: 'say'; itemId: string; text: string; 选择?: MessageChoice[] }
  | { t: 'step-start'; itemId: string; 种类: StepKind; 标题: string; dshJobId?: string }
  | { t: 'step-output'; itemId: string; text: string }
  | { t: 'step-end'; itemId: string; 种类: StepKind; 标题: string; 结果: string; 输出?: string; 文件?: string[]; dshJob?: DshJobChange }
  | { t: 'ask'; key: string; turnId?: string; ask: AskDetail }
  | { t: 'ask-gone'; key: string; 原因: string }
  | { t: 'turn-start'; turnId: string; sessionId?: string }
  /** 逐句大脑起进程或退出时，更新重启清理所需的进程号。 */
  | { t: 'process'; exitedPid?: number }
  | { t: 'turn-end'; turnId: string; 状态: '完成' | '被打断' | '失败'; 错误?: string }
  | { t: 'error'; message: string }
  | { t: 'exit'; code: number | null }
  /** 预热进程自行退出，只清接头，不打断发话。明确缺失的会话不用再试接。 */
  | { t: 'warm-exit'; missingResume?: string }
  /** 员工选的模型、思考等级不在这家这次报的列表里（下架了）：这一句照它自己的默认，带话那层在对话里说一声。 */
  | { t: 'delisted'; 模型?: string; 思考?: string }
  /** 接上的会话其实已经没了（起来后才报找不到）：丢掉旧会话号，下一句新开一段、带交接要点。 */
  | { t: 'session-lost' }
  | { t: 'handoff-skipped' }
  /** 新建会话的等待步骤（#118 R1a）：好＝false 这一步开始真做，true 做完了。 */
  | { t: 'wake'; 步: WakeStep; 好: boolean }

export interface StartOptions {
  cwd: string
  instructions: string
  /** 上次的会话号，接得上就接。 */
  resume?: string
  /** 上一个接头预热时已经确认这段会话不存在。 */
  resumeMissing?: boolean
  /** 换新版后，明确确认接回原会话才算成功。 */
  confirmResume?: boolean
  /** 你给这个员工选的模型、思考等级（不写就照它自己的设置）。 */
  模型?: string
  思考?: string
  /** 新开会话（不是接上旧的）时要一起交给它的交接要点。 */
  handoffIfNew?: string
  /** 只有确定要新开，且还没接到新会话的首轮说明时才取交接。 */
  prepareHandoffIfNew?: () => Promise<string | undefined>
  /** 点选项答回原会话：只许接上这个会话，接不上就报错，不许悄悄新开一段。 */
  requireResume?: string
  /** 换大脑时写的、还没交到新大脑手里的交接：新开、接上旧会话都带。 */
  handoffPending?: string
  /** 首发前仍须核对的供应商和模型。 */
  handoffRecipient?: string
}

export async function freshHandoff(o: StartOptions): Promise<string | undefined> {
  return o.handoffPending ?? (await o.prepareHandoffIfNew?.()) ?? o.handoffIfNew
}

/** 原会话明确缺失，待发的话还没执行。 */
export class MissingResume extends Error {}

/** 接头已确认未送达，可由用户重新发出。 */
export class SendRejected extends Error {}

export interface SendReceipt {
  turnId: string
  送达未确认?: true
}

export interface Brain {
  keyRevision?: number
  readonly id: BrainId
  /** 发话后接头已经掌握的生效设置，供后台活记账。 */
  readonly appliedSetting?: BrainSetting
  /** 这一组进程实际连的第三方供应商；官方模型没有这个值。 */
  readonly provider?: string
  /** 这一组进程实际用的原生模型名（第三方时）。 */
  readonly providerModel?: string
  /** 起着的进程号（强行关掉 Crewdeck 后，下次启动据此清掉留下的旧进程）。 */
  readonly pid?: number
  /** 起进程、握手、查登录方式（不花额度）。 */
  open(): Promise<BrainInfo>
  /** 不发话先问一次它支持什么（DeepSeek Harness 用它拿供应商目录）；拿不到不影响准备。 */
  probe?(cwd: string, resume?: string): Promise<void>
  /** 问这个模型支持哪些思考档位（DeepSeek Harness 用临时会话问，不碰正在聊的那条）；问不到返回 undefined。 */
  effortsFor?(model: string, cwd?: string): Promise<string[] | undefined>
  /** 这个进程已经跟不上它自己的设置了（比如 DeepSeek 设置里的默认不在这个进程的目录里），发这一句前要重开。正在重读设置时等读完再答。 */
  stale?(pick: BrainSetting): Promise<boolean>
  /** 重新问一次它能选哪些模型（打开大脑面板时）；有变化经 info 事件推给面板。不开新会话、不打断正在聊的。 */
  refreshModels?(): Promise<void>
  /** 选中员工时先把会话进程起好、等到它准备好（Claude 等到 system/init；不发话、不花额度）。发话时设置对得上就直接用，对不上关掉重开。 */
  prewarm?(opts: StartOptions): Promise<void>
  /** 开一个会话或接上次的。逐句接头等真开始后通过 turn-start 确认会话号。 */
  /** note：接上旧会话时顺带要在对话里说一声的话（比如原来的模型下架了，已改过来接上）。 */
  start(opts: StartOptions): Promise<{ sessionId?: string; resumed: boolean; note?: string }>
  /** 在发话前为这一轮应用面板选择。等待途中可以停下。 */
  setTurnSettings?(settings: BrainSetting, stopped: () => boolean): Promise<void> | void
  /** 说一句；files 是你附的图片和文件（大脑能直接看图的交图，其余把位置写进话里）。 */
  send(text: string, files?: AttachFile[]): Promise<SendReceipt>
  /** 在独立只读轮里写交接，指定会话时只接这一个。 */
  draftHandoff?(prompt: string, request: HandoffRequest): Promise<string | undefined>
  interrupt(): Promise<void>
  /**
   * 这一轮还在跑时，把一句话插进这一轮（Codex 的异步提问靠这个边干边答）。
   * onTaken：它一收下就当场叫，赶在它接着说的话之前（回执和后面的话常常一起到）。
   */
  steer?(text: string, files?: AttachFile[], onTaken?: () => void): Promise<void>
  answer(key: string, a: AskAnswer): void
  close(): void
  onEvent(cb: (e: BrainEvent) => void): void
}
