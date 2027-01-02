import type { WatchView } from './watch'
import type { KeyAction, KeyRow, KeyRequest } from './api-keys'
// 主进程和页面共用的约定。只放数据的样子，不放逻辑。

import type { RosterAct, RosterCard } from './roster'
import type { DeptAction, DeptAsk, DeptDraft, DeptReply, DeptState } from './departments'
import type { TurnOutcome } from './outcome'
import type { 名册结果, 关于信息, 用量查询, 用量页 } from './usage'
import type { 额度卡, 额度预览, 额度脑 } from './quota'
export type { TurnOutcome } from './outcome'

export const BRAIN_IDS = ['claude', 'codex', 'dsh', 'agy'] as const

export type BrainId = (typeof BRAIN_IDS)[number]

export const BRAIN_NAMES: Record<BrainId, string> = {
  codex: 'Codex',
  dsh: 'DeepSeek Harness',
  agy: 'Antigravity',
  claude: 'Claude Code'
}

/** 已经下线的大脑：只在读旧记录、旧台账时用来显示名字，不参与选择和校验。 */
export const LEGACY_BRAIN_NAMES: Record<string, string> = { zcode: 'ZCode' }

export interface PeerAccess {
  能看: boolean
  能改: boolean
}

export const DEFAULT_PEER_ACCESS: PeerAccess = { 能看: true, 能改: false }

/** 员工.json 的第一版格式。 */
export interface EmployeeConfig {
  格式: 1
  协作?: PeerAccess
  名字: string
  头衔: string
  颜色?: string
  /** 按大脑带给它的环境变量（只收路径，比如大脑是 Codex 时用另一套 Shipwright 设置）。 */
  环境变量?: Partial<Record<BrainId, Record<string, string>>>
  /** 它要用、但不归 Crewdeck 管的软件（比如 Shipwright）。 */
  要装的软件?: Array<{ 名字: string; 在哪: string }>
  主脑: BrainId
  能换成: BrainId[]
  /** 只在本机解析时用：员工.json 里写着已下线的 ZCode 的地方；不会写回文件。 */
  旧ZCode?: Array<'主脑' | '能换成'>
  /** 在哪个目录干活：绝对路径、`~/…`、`{根}/…`（Crewdeck 数据根），或相对员工文件夹。 */
  工作目录: string
}

/** 「只有你能改」的文件和你上次确认过的版本比，现在怎么样。 */
export type GuardState =
  | { 状态: '一致' }
  | { 状态: '新来的'; 文件: string[] }
  | { 状态: '改过'; 变化: GuardChange[] }

export interface GuardChange {
  文件: string
  怎么变: '改了' | '新加' | '删了'
  /** 太大或不是文字时只说变了，不给内容。 */
  之前?: string
  之后?: string
}

/** 所有需要老板处理的待办事项种类（单一权威登记表：新增种类必须同步在侧栏生产者与呈现表补齐，否则编译与守护单测直接报错）。 */
export const BOSS_TODO_LABELS = ['回答', '验收', '看一眼', '入职', '存密钥', '看一眼长期页', '重新整理', '删除', '找回'] as const
export type BossTodoLabel = (typeof BOSS_TODO_LABELS)[number]
export type BossTodoSource = 'main/sidebar.ts' | 'renderer/components/sidebarModel.ts'

export const BOSS_TODO_META: Record<BossTodoLabel, { tone: 'ask' | 'normal'; source: BossTodoSource }> = {
  回答: { tone: 'ask', source: 'main/sidebar.ts' },
  验收: { tone: 'normal', source: 'main/sidebar.ts' },
  看一眼: { tone: 'normal', source: 'renderer/components/sidebarModel.ts' },
  入职: { tone: 'normal', source: 'renderer/components/sidebarModel.ts' },
  重新整理: { tone: 'normal', source: 'main/sidebar.ts' },
  看一眼长期页: { tone: 'normal', source: 'main/sidebar.ts' },
  存密钥: { tone: 'normal', source: 'main/sidebar.ts' },
  删除: { tone: 'ask', source: 'main/sidebar.ts' },
  找回: { tone: 'ask', source: 'main/sidebar.ts' }
}

export function bossTodoClassName(label: BossTodoLabel): string {
  return BOSS_TODO_META[label].tone === 'ask' ? 'todo-kind ask' : 'todo-kind'
}

export interface SidebarAction {
  longPage?: boolean
  label: BossTodoLabel
  text: string
  at: number
  seq?: number
  page?: string
}

/** 没看的会话（侧栏「等你的」）：谁没看、上次看过以后新来几轮、最后一条新回复是几时（毫秒）。 */
export interface UnseenState {
  名单: string[]
  数目: Record<string, number>
  时间: Record<string, number>
}

/** 一段对话的侧栏摘要。时间都是毫秒，缺少开工记录时不从本次打开窗口算。 */
export interface SidebarInfo {
  actions: SidebarAction[]
  started?: number
  background?: number
  spoke?: number
}

export interface EmployeeSummary {
  id: string
  /** 主对话这一轮走到「在想」、还没见字（侧栏副标题同步写「在想」）。 */
  在想?: boolean
  分身?: { 本人: string; 编号: number; 做完就关?: boolean }
  名字: string
  头衔: string
  颜色: string
  主脑?: BrainId
  /** 格式有问题时，逐条说哪一项错。 */
  问题: string[]
  /** 记着的当前大脑（不用等它的大脑起来或过目就能显示）。 */
  当前大脑?: BrainId
  核对: GuardState
  过目时间?: number
  /** 「要你过目」时，你看到的那一版的凭据；点「用这些」时原样带回去。 */
  核对凭据?: string
  /** 员工这会儿在干什么。 */
  状态?: WorkStatus
  等你回答?: boolean
  /** 只在试用可用时携带，含排队、正在做和等待员工回答。 */
  后台活?: number
  /** 后台正在做的事名（侧栏写这个，不写编号）。 */
  后台在做?: string[]
  /** Crewdeck 默认建的总管（排在最前）。 */
  总管?: boolean
  /** 总管文件夹的身份（同名换人时窗口据此认出不是同一位，旧草稿和附件不带给新的）。只有总管有。 */
  身份?: string
  /** 头像外形：颜色 1～7、形状 1～4（记在 Crewdeck 自己的状态里；总管固定，没有这一项）。 */
  外形?: Look
  /** 侧栏那一句：最后一条员工说的或你说的（你说的前面带「你：」），去掉了 Markdown 记号。 */
  最后?: { 谁: '你' | '员工'; 一句: string }
  /** 上一轮干完是什么结果（还在干、没说过话的没有）。 */
  结果?: TurnOutcome
}

export interface Look {
  色: number
  形: number
}

export type WorkStatus = '空闲' | '在干活' | '等你确认' | '在看后台的活'

/** 起的是哪份大脑程序、什么版本、怎么登录的。 */
export interface BrainBadge {
  脑: BrainId
  程序: string
  版本: string
  登录: string
  计费: '订阅' | '按量扣钱' | '账号额度' | '不知道'
  /** 走账号额度时，它这次报的额度档名（Antigravity 报的，比如「Antigravity Starter Quota」；没报就不写）。 */
  额度档?: string
  /** 实际在用的模型（知道才写）。 */
  模型?: string
  /** 模型被安全检查自动换掉了：从你选的那个换到哪个（自己换的不写）。 */
  换过?: { 从: string; 到: string }
  /** 实际在用的思考档位（知道才写）。 */
  思考?: string
  /** 实际在用的供应商显示名（官方不写）。 */
  供应商?: string
  /** DSH 的供应商目录回来了没有（没回来时先别报「用不了已选的设置」）。 */
  目录已加载?: boolean
  /** 该员工工作目录下 Codex 自己的默认模型。 */
  默认模型?: string
  /** 能选的模型和各自的思考等级（Codex 列得出；别的家用固定名单）。
   *  档位：问过 DeepSeek Harness 这个模型支持哪些档位没有（'有' / '无' / '没问到'）。 */
  可选模型?: Array<{ id: string; 名字: string; 组?: string; 组id?: string; 思考: string[]; 档位?: '有' | '无' | '没问到'; 确认?: boolean; 默认?: boolean }>
}

export interface HelperRow {
  名字: string
  负责: string
  大脑?: BrainId
  模型?: string
  模型名?: string
  思考?: string
  默认?: boolean
  问题?: string
  刚改?: boolean
  没登录?: boolean
}

/** 资料面板「上下文」：按当前设置新开对话会带入的开场说明，和发话时拼的同一份。 */
export interface ProfileContext {
  /** 各节（名字照 instructionSections）和字数；换行是节与节之间的空行。读不出时只给「读不到」。 */
  开场?: { 总: number; 块: Array<{ 名: string; 字: number }>; 换行: number }
  读不到?: string
  /** 每轮另附在你这句话后面的帮手名单（0 = 不附）。 */
  另附: number
  /** 标题上写的名单字数：一行帮手都没有是 0，读不出时不给。 */
  名单?: number
  /** 做事方法：只带位置，这里给全文字数供参考（读不出或太大时没有字数）。 */
  方法: Array<{ 文件: string; 字?: number }>
  /** 长期页里真正记下的字数：每行连同换行，标题和空行不算，空的是 0（还没用上长期页时不给）。 */
  长期页已记?: number
  /** 还没用上长期页时，开场实际带的旧记忆条数（最多 20）。 */
  旧记忆条数?: number
}

export interface HelperProfile {
  名单: HelperRow[]
  改过?: string
  问题?: string
}

export interface SwitchOptions {
  models: NonNullable<BrainBadge['可选模型']>
  setting: { 模型?: string; 思考?: string }
  versions?: Record<string, string>
  known?: boolean
}

export interface Runtime {
  请存密钥?: KeyRequest
  状态: WorkStatus
  /** 还在等你的卡编号：只有这些卡显示按钮。 */
  待答: string[]
  队列?: QueuedMessage[]
  /** 回答已送给大脑、但记录没写进去的卡：卡编号 → 你的回答。 */
  已答?: Record<string, string>
  大脑?: BrainBadge
  /** 现在用的大脑（换过的就是换的）、能换成哪些。 */
  现在?: BrainId
  能换?: BrainId[]
  /** 这一版 Crewdeck 接上了的大脑（没接上的换大脑按钮灰掉）。 */
  接上了?: BrainId[]
  /** 现在的大脑起不来的原因（目前只有 Antigravity 报：没装时写怎么装）。 */
  起不来?: string
  /** 你给现在这个大脑选的模型、思考等级（没选就照它自己的设置）。 */
  选的?: { 模型?: string; 思考?: string }
  /** 点了「新开对话」还没发第一句：那条分隔线的序号，这时能撤回。 */
  新对话?: number
  /** Claude Code 能选什么（问它自己要的；别家看「大脑.可选模型」）。每个模型带自己的思考等级。
   *  版本：每个简称的实际版本（简称→全名，没见过的不写）。问到：false 是兜底猜的列表，这时不标「已下架」。 */
  能选?: { 列表: Array<{ id: string; 名字: string; 思考: string[]; 默认?: true }>; 版本?: Record<string, string>; 问到: boolean }
}

/** 对话页输入框上方「手上的活」托盘：一件后台活一行。 */
export type CommandStatus = '在跑' | '跑完' | '没过' | '没跑起来' | '被打断' | '停掉'
export interface CommandProgress {
  种类: string
  已过: number
  没过: number
  总数?: number
  失败项: string[]
  最后一行?: string
  原因?: string
  详情?: string
  退出码?: number
}
export type CommandAction = '停掉' | '重跑' | '日志'
export type TrayStatus = CommandStatus | '排着' | '在做' | '等你回答' | '等员工定' | '做完' | '被打断' | '卡住'

export interface TrayRecord {
  /** ISO 时间。 */
  时间: string
  一句: string
}

export interface TrayTask {
  网络提示?: string
  命令?: CommandProgress
  编号: number
  标题: string
  状态: TrayStatus
  /** 最新一句进度；没有进度句时是最近做完的一步。 */
  进度: string
  /** 交给哪家大脑做（台账里写的；没写就是员工自己的大脑）。 */
  大脑: string
  模型?: string
  模型名?: string
  思考?: string
  /** 开工、结束时间（ISO）；排着、旧账没有开工时间的不带。 */
  开始?: string
  结束?: string
  /** 卡住状态的起点（ISO）；旧账没记下时不带。 */
  卡住于?: string
  /** 做完的验收页：从结案内容里认出来的本机路径或网址。 */
  验收页?: string
  /** 只标记还没打开、做完后也没在本人或分身发过话的验收页。 */
  待验收?: true
  /** 展开时看的进度记录：开工、进度句、最后的等/卡/做完。 */
  记录: TrayRecord[]
}

type Activity = { 员工: string; 名字: string; 开始: string }
export type DailyActivity = Activity & { 类型: '日报'; 补写: boolean }
export type FirstPageActivity = Activity & { 类型: '整理' }
export type MemoryActivity = FirstPageActivity | DailyActivity
export type DailyProfile = { 开着: boolean; 日报: { 日期: string; 标题: string }[]; 总数: number; 读失败?: boolean }

/**
 * #139 后台活交回后员工自己那一轮（内部轮）还没对老板开口时，他在干什么。
 * 显示：开始满 20 秒（测试可调），托盘才出这一行、底部那句才换成具体步骤；件数是这一轮交给员工的后台活和命令结果。
 */
export interface SelfWork {
  名字: string
  大脑: string
  /** ISO 时间。 */
  开始: string
  件数: number
  显示: boolean
  步数: number
  在跑?: { 种类: string; 标题: string; 开始: number; 第: number; 最后一行?: string }
  刚做完?: { 种类: string; 标题: string; 结束: number; 结果?: string; 第?: number }
  进度?: string
  进度在第?: number
  /** 这一轮写过的「进度：」，按时间先后；开头一条是开始核对。 */
  记录: TrayRecord[]
}

export interface TrayView {
  记忆活动?: MemoryActivity[]
  自己?: SelfWork
  任务: TrayTask[]
}

/** 选择题：选了第几个（从 0 数）、写了什么。 */
export type CardAnswer = { 允许: boolean } | { 回答: Record<string, string | { 选: number[]; 写: string }> }

/** 文件卡读到的一份文本。 */
export type TextResult =
  | { ok: true; path: string; name: string; kind: 'md' | 'txt' | 'json'; text: string; 指纹: string; 改于: string }
  | { ok: false; 原因: string; 路径?: string }

/** 新建会话的等待行（#118 R1/R2）：步骤名照 R1a，到＝正在做第几步（最后一步是「在想」），起＝发出时刻，平时＝R3 的「平时约 X 秒」。 */
export interface WaitView { 步骤: string[]; 到: number; 起: number; 平时: number; /** Codex 还在开会话（thread/start 没回来）：「在想」先不转圈。 */ 开会话中?: true }

/** 换大脑走哪条路（#118 R8/R9）：主进程点「切换」时定好，写不了改由新大脑补写时再推一次。
 *  路线：1 旧大脑写、2 短对话直接带入、3 新大脑补写、4 新大脑写、5 两边都不写；轮数＝老板已送达的消息条数；约＝写交接大脑平时用时（秒）。 */
export interface SwitchRoute { 阶段: 'connecting' | 'handover'; 路线: 1 | 2 | 3 | 4 | 5; 中间: string; 轮数: number; 约?: number; 写?: BrainId; 起: number }

/** 主进程推给页面的实时消息。 */
export type Live = { 员工: string } & (
  | { t: 'clone-deferred'; 开着: boolean }
  | { t: 'clone-closed'; 本人: string }
  | { t: 'clone-error'; 错误: string }
  | { t: 'delta'; itemId: string; text: string; replace?: boolean }
  | { t: 'step-start'; itemId: string; 种类: string; 标题: string }
  | { t: 'step-output'; itemId: string; text: string }
  | { t: 'entry'; entry: LogEntry }
  | { t: 'status'; 状态: WorkStatus; 发送预览?: string; 唤醒中?: boolean; 连接供应商?: string; 等待?: WaitView; 在想?: boolean }
  | { t: 'tasks'; 后台活?: number; 后台在做?: string[] }
  /** 这位员工「手上的活」变了：新一件、进度、状态、老板回话都推一次。 */
  | { t: 'tray'; 托盘: TrayView }
  | { t: 'page-opened' }
  /** 总管管员工的卡变了；名册：员工或部门也变了，要重读。 */
  | { t: 'roster'; 名册?: true }
  /** 「在盯」变了（价、开关、新到的线）；没有「在盯.md」是 null。 */
  | { t: 'watch'; 在盯: WatchView | null }
  | { t: 'queue'; 队列: QueuedMessage[]; 等你回答: boolean }
  | { t: 'info'; info: BrainBadge }
  | { t: 'handover'; request: string; 路线?: SwitchRoute }
  | { t: 'turn'; 结果: TurnOutcome; 不通知?: boolean }
  | ({ t: 'unseen' } & UnseenState)
  | { t: 'go'; 序号?: number }
  /** Claude Code 简称对应的实际版本更新了（不属于哪个员工，员工 为空）。 */
  | { t: 'model-versions'; 版本: Record<string, string> }
  /** Claude Code 报的能选模型变了（启动、升级后、打开面板时问到的）。 */
  | { t: 'claude-models'; 能选: NonNullable<Runtime['能选']> }
)

export type EntryKind = '你' | '员工' | '过程' | '确认' | '记住' | '标记'

/** 你发给员工的一个附件（图片或文件）。 */
export interface Attachment {
  名字: string
  /** 你电脑上的原位置；粘贴来的截图存在员工文件夹里，这里写相对员工文件夹的路径（在文件夹里为 true）。 */
  路径: string
  种类: '图片' | '文件'
  大小?: number
  在文件夹里?: boolean
}

/** 资料里「例行任务」一块的一条（员工自己记在「例行任务.md」里）。 */
export interface RoutineItem {
  id: string
  /** 什么时候，如「每天 11:05」；读不懂的为空。 */
  时间: string
  /** 要干什么；读不懂的是原文。 */
  事: string
  /** 开关（只记在 Crewdeck 自己的状态里）。 */
  开着: boolean
  /** 读不懂的原因。 */
  问题?: string
}

/** 页面交给主进程的附件：拖进来、选进来的给原位置；粘贴的截图没有原文件，给内容（base64）。 */
export type SendFile = { 路径: string } | { 名字: string; 数据: string }

/** 大脑在回话里带的选择题（Codex 的异步提问）：题面和可点的选项。 */
export interface MessageChoice {
  标题: string
  选项: string[]
  说明?: string[]
}

export interface QueuedMessage {
  id: string
  文字: string
  附件: string[]
  状态: '排队中' | '还没发' | '断网了，联网后自动发' | '电脑刚醒，正在检查网络'
  原因?: string
  可发: boolean
}

export interface DeliveryProof {
  公开提问摘要?: string
  实例: string
  大脑: BrainId
  会话摘要: string
  消息: number
  原文摘要: string
  文件: Record<string, { 项目: string; 指纹: string }>
}

export interface LogEntry {
  /** 记录当时的脑、第三方供应商和刷新时间，历史提示不跟当前选择或新额度变化。 */
  额度用完?: { 脑: BrainId; 供应商?: string; 刷新于?: number; 已提醒?: true }
  /** 仅在公开用户轮正常结束时，引用最后一条正式交付。 */
  交付依据?: DeliveryProof
  分身开场?: true
  /** 新开对话的分隔线，每条一个号；撤回那条写同一个号。 */
  分段?: { 号: string; 撤回?: true }
  /** 此条对话所在的回合使用了第三方供应商。 */
  外部模型?: true
  /** 新会话的交接标记之前，最后一条属于旧会话的对话序号。 */
  交接起点?: number
  消息ID?: string
  序号: number
  时间: string
  类: EntryKind
  内容: unknown
  /** 「你」那条带的附件（你打的字还是放在内容里）。 */
  附件?: Attachment[]
  /** 翻译过的大脑报错：英文原文留在这里（只进原始记录，界面不显示）。 */
  原文?: string
  /** 到点由 Crewdeck 替你发的那一句（例行任务）；补跑的带「补跑」。 */
  例行任务?: { 事: string; 补跑?: boolean; 时刻?: string; /** 盯盘到了叫醒员工的那一句：写对话里那行小字，空的是前面已经写过。 */ 盯?: string }
  /** 「员工」那条回话里带的选择题（Codex 边干边问的）：题面和可点的选项。 */
  选择?: MessageChoice[]
  /** 问这道题时在用的会话号：答的时候据此认还是不是同一段会话。 */
  会话?: string
  /** 问这道题时那一轮的轮号：这一轮还在跑时，答案可以直接插进这一轮。 */
  轮?: string
  /** 「你」这条是点哪条提问答的（那条员工回话的序号）：只算答那一条，不把别的提问一起收掉。 */
  答题?: number
  /** 只在 send 的返回里有：你在它还没收到时点了停下，这句没发出去（字和附件还该留在框里）。不写进记录。 */
  未发出?: boolean
}

export interface MemoryItem {
  文件: string
  一句话: string
  时间: string
}

export interface EmployeeDetail {
  概要: EmployeeSummary
  我是谁: string
  配置?: EmployeeConfig
  工作目录?: string
  文件夹: string
  长期页?: import('./long-page').PageView
  对话: LogEntry[]
  /** 它自己记的例行任务（读不出来的也列，带原因）。 */
  例行任务: RoutineItem[]
  读不出的行: number
  /** 某一段对话整段读不出时（不是某一行坏了），说清是哪段。 */
  对话出错: string[]
  /** 「只有你能改」的每个文件和它的内容（打码后），过目时给你看。 */
  要过目的文件: Array<{ 文件: string; 内容: string }>
  /** 和上面这些正文出自同一次读取的凭据；点「用这些 / 用新的」时带回去。 */
  过目凭据?: string
  /** 对话前面还有更早的（往上翻再取）。 */
  还有更早?: boolean
  /** 和正文、凭据出自同一次读取的过目状态（新来的 / 改过），过目面板只照它显示。 */
  过目状态?: Exclude<GuardState, { 状态: '一致' }>
}

/** 什么时候叫你（设置里的四个开关，默认全开；存在 Crewdeck 自己的设置里）。 */
export type NotifyPermission = 'allowed' | 'denied' | 'unknown' | 'unavailable'

/** 系统通知设置里的「标记应用图标」开关；读不到时是 unknown。 */
export type NotifyBadgeSetting = 'on' | 'off' | 'unknown'

/** 设置页要的两件事放在一次查询里，避免权限和标记开关读到不同时候的状态。 */
export interface NotifyStatus {
  permission: NotifyPermission
  badgeSetting: NotifyBadgeSetting
}

export interface NotifySettings {
  问了你: boolean
  做完了: boolean
  程序坞: boolean
}

/** 预载脚本给页面开的口，页面只能用这些。 */
export type CloneCloseResult =
  | { 状态: '已关' | '做完就关' }
  | { 状态: '空闲'; 名字: string; 本人: string; /** 手上几件卡住的活；关掉后留在记录里，不会再自己接着跑。 */ 卡住?: number }
  | { 状态: '在干活' | '等你回答'; 名字: string; 本人: string; 进度?: string; 步数?: number; /** 手上几件卡住的活；关掉后留在记录里，不会再自己接着跑。 */ 卡住?: number }

/** 第三方模型接入：一家供应商给界面看的。 */
export interface ProviderInfo {
  id: string
  name: string
  type: '按量' | '套餐'
  keySet: boolean
  keyReadable: boolean
  /** Key 后四位，只给界面认人用。 */
  keyTail?: string
  /** 这家支持哪些思考档位。 */
  efforts: string[]
  models: Array<{ id: string; name: string; effort: string | null }>
  lastResults: Record<string, { ok: boolean; reason: string | null; message: string | null; at: string; fresh?: boolean }>
}
export interface ProviderList {
  providers: ProviderInfo[]
  retesting: string[]
}

/** 自动更新的状态（#95）和最后一次检查的结果（#115，at 是查完的时刻）。 */
export type ReleaseUpdateStatus =
  | { version: string; phase: 'downloading' | 'retrying' | 'unsupported' }
  | { version: string; phase: 'ready'; count: number }
  | { version: string; phase: 'manual'; reason?: string }
  | { phase: 'checking' }
  | { phase: 'latest' | 'offline' | 'limited'; at: number }

export interface BrainAccessRow {
  id: BrainId
  current?: string
  latest?: string
  /** 由应用管理或只能手动升级时，设置页不能启动升级命令。 */
  updateVia?: 'chatgpt' | 'manual'
  connection?: '未安装' | '已连接' | '未登录' | '无法连接'
  checking?: boolean
  upgrading?: boolean
  waiting?: boolean
  failure?: string
}

export type SubmitResult = { 已入队: true } | { 已送: LogEntry } | { 已记下: LogEntry; 失败: string }

export interface CrewdeckApi {
  list(): Promise<EmployeeSummary[]>
  /** 侧栏拖出来的员工先后：ids 是拖完后的整份名册（总管在最前）；返回照新顺序排好的名册。 */
  setEmployeeOrder(ids: string[]): Promise<EmployeeSummary[]>
  /** 部门（#147）：读、做一个动作、让总管先分（问清发给谁 → 发 → 停）。 */
  departments(): Promise<DeptState>
  departmentsAct(action: DeptAction): Promise<DeptReply>
  departmentsAsk(): Promise<DeptAsk>
  departmentsDraft(token: string): Promise<DeptDraft>
  departmentsStop(): Promise<void>
  profileHelpers(id: string): Promise<HelperProfile>
  profileContext(id: string): Promise<ProfileContext>
  detail(id: string, seq?: number): Promise<EmployeeDetail>
  send(id: string, text: string, files?: SendFile[]): Promise<LogEntry>
  submit(id: string, text: string, files?: SendFile[]): Promise<SubmitResult>
  queueAction(id: string, message: string, action: 'send' | 'withdraw'): Promise<void>
  /** 重试原话和附件，返回原记录，不再记一条「你」。 */
  retry(id: string): Promise<LogEntry>
  /** 拖进来、选进来的文件在你电脑上的位置（粘贴的截图没有，给空）。 */
  pathOf(file: File): string
  /** 对话里「你」那条第几个附件的小图（图片才有；原文件找不到给空）。 */
  thumb(id: string, 序号: number, 第几个: number): Promise<{ 图?: string; 没了?: boolean }>
  /** 点对话里「你」那条的图片缩略图：照记录认出原图，用系统默认程序打开；原文件不在了给 没了。 */
  openImage(id: string, 序号: number, 第几个: number): Promise<{ ok?: true; 没了?: true; 打不开?: string }>
  openClone(id: string): Promise<{ id: string; 员工: EmployeeSummary[] }>
  /** 关分身。时机不写：空闲就关、忙就返回问题；ask：只问不关（空闲也返回名字）；later：做完再关；now：现在停下关掉。 */
  closeClone(id: string, 时机?: 'ask' | 'later' | 'now'): Promise<CloneCloseResult>
  createDemo(): Promise<EmployeeSummary[]>
  /** 员工已改掉该行时，deleted 为 false，仍返回最新列表。 */
  deleteRoutine(id: string, 任务: string): Promise<{ deleted: boolean; list: RoutineItem[] }>
  /** 例行任务开关：只停用、不删除，记在 Crewdeck 自己的状态里。 */
  setRoutine(id: string, 任务: string, 开着: boolean): Promise<RoutineItem[]>
  /** 出事就叫你：员工在盯什么、开关一条、删一条（只去掉「在盯.md」里那一行）。 */
  watch(id: string): Promise<WatchView | null>
  setWatch(id: string, 线: string, 开着: boolean): Promise<WatchView | null>
  deleteWatch(id: string, 线: string): Promise<WatchView | null>
  /** 总管管员工（#168）：对话里的卡，点卡上的按钮。 */
  roster(): Promise<RosterCard[]>
  rosterAct(act: RosterAct): Promise<RosterCard[]>
  /** 删除员工：文件夹挪进数据目录的「删掉的员工」（不是彻底删掉，能找回来）。总管不能删；它在干活时不行；挪不动就什么都不动、说原因。 */
  removeEmployee(id: string, 分身?: string[]): Promise<EmployeeSummary[]>
  /** 把删掉的总管照模板叫回来（没有总管时侧栏底下「+ 总管」用）；已经有「总管」文件夹就认它。新建返回 新建: true。 */
  restoreChief(): Promise<{ 员工: EmployeeSummary[]; 新建: boolean }>
  /** 你在档案里给员工改名（不用再过目）。 */
  rename(id: string, 名字: string): Promise<EmployeeSummary[]>
  setPeerAccess(id: string, key: keyof PeerAccess, enabled: boolean): Promise<PeerAccess>
  /** 总管桌面上的草稿。 */
  listDrafts(): Promise<DraftSummary[]>
  /** 入职：把你看过的这一版草稿挪进员工名册。 */
  hire(id: string, 凭据: string): Promise<EmployeeSummary[]>
  retryLongPage(id: string): Promise<void>
  decideLongPage(id: string, token: string, use: boolean): Promise<string | undefined>
  acceptGuard(id: string, 凭据: string): Promise<EmployeeSummary[]>
  boot(): Promise<{ 根: string; 错误?: string }>
  openFolder(id: string): Promise<void>
  /** 点了员工话里的链接：网页用浏览器打开，本机图片用系统看图程序打开，其余本机文件在访达里定位，别的不理。 */
  openLink(href: string, id?: string): Promise<void>
  /** 仅定位交付卡上的本机网页，不记已读。文件找不到时返回 false。 */
  revealDelivery(href: string): Promise<boolean>
  /** 文件卡：读员工话里的 md/txt/json/log（相对路径按 from 这份所在的文件夹算）；不是可读文本的回固定原因，窗口回落到 openLink。 */
  readText(href: string, id?: string, from?: string, exact?: boolean): Promise<TextResult>
  /** 文件卡真把这一版摆上了：在员工对话里记一笔（指纹 + 文件改于；同一份同一版不重复）。 */
  noteOpened(id: string, file: string, 指纹: string, 改于: string): Promise<void>
  /** now：手上有什么先给什么，不等大脑起来（面板先画出来用）。 */
  runtime(id: string, now?: boolean): Promise<Runtime>
  /** 打开大脑面板时：让现在的大脑重新问一次能选的模型，问完给最新的。 */
  refreshModels(id: string): Promise<Runtime>
  /** 这位员工（含分身）手上的后台活：对话页输入框上方那块托盘。 */
  command(id: string, number: number, action: CommandAction): Promise<number | undefined>
  daily(id: string, enabled?: boolean, all?: boolean): Promise<DailyProfile>
  dailyReport(id: string, day: string): Promise<string>
  progress(id: string): Promise<TrayView>
  sidebar(id: string): Promise<SidebarInfo>
  answer(id: string, 卡: string, a: CardAnswer): Promise<void>
  /** 答回话里带的提问：answers 是每道题选的和写的（空着算跳过）；答案发回提问的那个 Codex 会话。 */
  pickChoice(id: string, 序号: number, answers: import('./ask').AskReply[], files?: SendFile[]): Promise<LogEntry>
  /** 留：框里已经有新写的，没发出去的那句留在对话里，不放回框。 */
  stop(id: string, 留?: boolean): Promise<void>
  switchPreview(id: string, to: BrainId): Promise<SwitchOptions>
  switchOptions(id: string, to: BrainId, model?: string): Promise<SwitchOptions>
  switchBrain(id: string, to: BrainId, setting?: SwitchOptions['setting'], request?: string, shown?: string): Promise<'cancelled' | void>
  cancelConnection(id: string, request: string): Promise<boolean>
  /** 同一个员工原地新开一段对话；发第一句之前能撤回。 */
  newChat(id: string): Promise<void>
  undoNewChat(id: string): Promise<void>
  /** 给这个员工的某个大脑选模型、思考等级（不写那项就是照它自己的设置）；下一句起生效。 */
  setBrainSetting(id: string, brain: BrainId, s: { 模型?: string; 思考?: string }): Promise<void>
  /** 读员工文件夹里的一份交接要点。 */
  handoff(id: string, file: string): Promise<string>
  /** 往上翻：取「在第几条之前」的更早一段对话。 */
  older(id: string, before: number): Promise<{ 对话: LogEntry[]; 还有更早: boolean }>
  /** 总管对话里那些入职了的卡。 */
  hired(): Promise<Array<{ id: string; 名字: string; 头衔: string; 时间: string; 部门?: string; 没了?: true }>>
  /** 窗口告诉主进程在看谁、窗口在不在前面（看着的那位清掉没看的点）。 */
  viewing(id: string | undefined, focused: boolean): Promise<void>
  /** 没看的会话：名单、每个新来几轮（红色数字）、最后一条新回复的时刻。 */
  unseen(): Promise<UnseenState>
  /** 设置里的通知开关。 */
  settings(): Promise<NotifySettings>
  setSettings(s: NotifySettings): Promise<NotifySettings>
  notificationPermission(): Promise<NotifyStatus>
  notificationAction(action: 'request' | 'settings' | 'test'): Promise<NotifyStatus>
  /** 打开或唤起设置窗口，可直达「大脑接入」、「额度」、「技能与插件」或「关于」（关于会滚到顶）。 */
  openSettings(tab?: 'provider' | 'quota' | 'skills' | 'about'): Promise<void>
  skills(): Promise<import('./skills').Catalog>
  revealSkill(id: string): Promise<void>
  requestSkill(id: string): Promise<void>
  onSkillRequest(cb: (text: string) => void): () => void
  /** 检查接入时定位到官方大脑或第三方供应商。 */
  inspectBrain(id: BrainId, provider?: string): Promise<void>
  /** 不传动作只读进度。升级仅允许指定一家已查到新版的大脑。 */
  brainAccess(action?: 'check' | 'upgrade', id?: BrainId): Promise<BrainAccessRow[]>
  /** 第三方模型接入：列表、存 Key、加/删模型、测一下。 */
  apiKeys(action: KeyAction): Promise<KeyRow[]>
  answerKey(id: string, card: string, secret?: string): Promise<void>
  providerList(): Promise<ProviderList>
  providerSetKey(id: string, key: string): Promise<ProviderList>
  providerAddModel(id: string, name: string): Promise<ProviderList>
  providerUpdateModel(id: string, modelId: string, effort: string | null): Promise<ProviderList>
  providerRemoveModel(id: string, modelId: string): Promise<ProviderList>
  providerTest(id: string, modelName: string): Promise<ProviderList>
  /** 用量页的名册：只读名字、文件夹身份和已记下的外形；读不出来和「名册是空的」分开。 */
  usageRoster(): Promise<名册结果>
  /** 用量页一页数据（30 天 + 选中天 + 展开员工 + 自检）；只读日文件。 */
  usagePage(查询?: 用量查询): Promise<用量页>
  /** 点进「员工」页先看的：上次的结果或名单，马上就有，不等数完。 */
  usageStaffFirst(): Promise<import('./staff').员工先看>
  /** 「员工」页：每位在册员工按天、按月的次数；只有数，没有对话内容。 */
  usageStaff(): Promise<import('./staff').员工情况>
  /** 离开「员工」页：正在数的停下。 */
  usageStaffLeave(): Promise<void>
  /** 主窗口到前面来、选中这位；已经被删掉的返回 false。 */
  usageStaffGo(id: string, 身份: string): Promise<boolean>
  /** 补扫写入新证据后，通知用量页自动重查当前展开的一行。 */
  onUsageInvalidated(cb: () => void): () => void
  /** 额度页一家的卡：Claude Code 读它干活时报过的，Codex、Antigravity 当场问它们的官方程序，DeepSeek 不查（按它配置的套餐或按量）；没装的是「没装」。 */
  quota(脑: 额度脑): Promise<额度卡>
  /** 只由在看的对话请求，主进程核实当前大脑和额度后才记一行。 */
  noteQuota(id: string, brain: BrainId): Promise<void>
  /** 打开额度页先问一句：先画哪张卡（旧数），要不要后台去问官方程序。 */
  quotaPreview(脑: 额度脑): Promise<额度预览>
  /** 主进程认出 Codex 换号、旧数作废时叫页面撤下旧数字；返回取消订阅。 */
  onQuotaInvalid(cb: (脑: 额度脑) => void): () => void
  /** 设置「关于」：版本、员工文件夹和最近 5 版更新内容。 */
  about(): Promise<关于信息>
  /** 更新内容（#113）：不带参数取这次启动要弹的卡（没有给空）；'seen' 记下看过当前版。 */
  whatsNew(action?: 'seen'): Promise<import('./whats-new').更新卡 | undefined>
  /** 这次运行查到的新版。没有较新版本时为空。 */
  latestRelease(): Promise<ReleaseUpdateStatus | undefined>
  onReleaseStatus(cb: (status: ReleaseUpdateStatus | undefined) => void): () => void
  onUpdateRestartConfirmation(cb: () => void): () => void
  restartForUpdate(visibleCount: number): Promise<void>
  /** 用默认浏览器打开已查到的新版发布页；onlyPage 为 true 时（关于「查看说明」）只开网页，不重新准备下载。 */
  openLatestRelease(onlyPage?: boolean): Promise<void>
  /** 当场查一次新版（打开「关于」、点「检查更新」/「重试」）；正在下载、已下好时不查。 */
  checkRelease(): Promise<void>
  /** 订阅实时消息，返回取消订阅的函数。 */
  onLive(cb: (l: Live) => void): () => void
}

export const AVATAR_COLORS = ['#4f7a74', '#6b6f9a', '#8a6b55', '#7a6b8f', '#5d7f96', '#8f6b7a'] as const

/** 总管起草、还没入职的员工。 */
export interface DraftSummary {
  起草于?: number
  id: string
  名字: string
  头衔: string
  主脑?: BrainId
  能换成?: BrainId[]
  工作目录?: string
  我是谁: string
  方法: string[]
  /** 入职时一起认下的设置原文（员工.json、可选的大脑设置和派活固定交代）。 */
  设置原文: string
  /** 入职前查出的问题；空的才能入职。 */
  问题: string[]
  /** 这会儿能不能出「入职」卡（检查通过、总管桌面上没有后台活在写）。对话里的卡、侧栏只认它。 */
  出卡?: boolean
  /** 招的时候说了放哪个部门，入职就进去（#168）。 */
  部门?: string
  /** 你看到的这一版：点「入职」时原样带回去。 */
  凭据: string
}
