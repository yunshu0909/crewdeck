import type { LogEntry } from '../../shared/types'
import type { TaskRecord } from '../tasks/ledger'
import { digest } from './project'

// 否定的意图、接收方和传播动作分开看。指明其他接收方时，“不再”“不想”也可能是限制。
// 只是在描述本窗口行为、故障或表达风格，不等于要求跨分身保密。
const deny = /禁止|严禁|限制|谢绝|无需|避免|不得|不(?:需要|希望|打算|方便|愿意?|想|用|允许|应该|准|可以?|应|必|要|能|许|再|会)?|(?<!分|区|辨|特)别(?!的)|勿/g
const sharing = /共享|分享|转发|转给|传给|外传|传播|透露|泄露|扩散|公开|外发|往外|(?:传|发|说|讲|散布|带)出(?:去|来)|跨会话/
// 禁止对内容做记录包括动词带宾语的情形。格式选择、校对和运行指标不表示限用。
const retention = /记住|记下|留存|留档|存档|长期保存|(?:做记录|记录|保存)(?!错|为|成|耗时|用时|时长|速度|次数|格式|按钮|功能)/
const destination = /分身|副本|会话|对话|聊天|窗口|员工|别人|其他人|第三方|任何人|别处|地方|外面|外部/
const elsewhere = /其[他它]|别的|另一?|其余|另外|别处|别人|他人|任何|第三方|(?:后续|以后|更多)的?(?=会话|窗口|聊天|对话|分身)|之外|以外|外面|外部|跨/
const memory = /记忆|记事|接续记录|历史记录|工作记录|上下文|档案/
const writing = /(?:记|记录|写|存|保存|放|转存|传|带|加|纳)[入到在进为作]|收录|保存|留|进|同步|复制|转存/
const transfer = /带|放|转|挪|传|发[给往到至]|给|流入|告诉|通知|看|读|翻阅|查阅|听|访问|知晓|知道|可见|沿用|使用|获取|拿到|提(?:及|起|到)?|说|讲|讨论|复述|引用|入库/

function limitsSharing(part: string, index: number, clauses: string[]): boolean {
  const previous = clauses[index - 1] ?? ''
  const scope = destination.test(previous) && /里|中|对|向|给/.test(previous) ? previous + part : part
  for (const match of part.matchAll(deny)) {
    const action = part.slice(match.index + match[0].length).replace(/^(?:再|随意|私自|擅自)/, '')
    const direct = (verb: RegExp) => action.search(verb) === 0
    const object = /^(?:把|将|让|给|在|向|对|往|被|分身|跟|和|同|与)/.test(action)
    const send = direct(sharing) || (object && sharing.test(action))
    const keep = direct(retention) || (/^(?:把|将)/.test(action) && retention.test(action))
    const route = direct(transfer) || direct(writing) || object || action.search(elsewhere) === 0 || action.startsWith('出现')
    if (!route && !send && !keep) continue
    // 能力故障的主语可能就是其他分身。限制接收者时则是“不能让 / 给其他分身…”。
    if (match[0] === '不能' && /分身$/.test(part.slice(0, match.index)) &&
        /^(?:读取|访问|看到|打开|使用)/.test(action) && /修复|解决|故障|问题|之前|切换后/.test(part)) continue
    const directed = destination.test(scope) && (elsewhere.test(scope) ||
      /分身/.test(scope) && /让|向|跟|和|给|与|被|同|对|间/.test(action))
    if (directed && (send || transfer.test(action) || writing.test(action) || /出现/.test(action))) return true
    if (match[0] === '不再' && keep && /以后|今后|往后|这[批份段条个次]|本[轮次条份]/.test(part)) return true
    if (/^不(?:会|再)$/.test(match[0])) continue
    if (send || keep || /^(?:记录|同步|保存)$/.test(action)) return true
    if (memory.test(part) && writing.test(action)) return true
    // “分身不能访问目录”是能力描述。带有跨实例对象或指令时仍按限制处理。
    if (match[0] === '不能' && /分身$/.test(part.slice(0, match.index)) && !elsewhere.test(scope)) continue
    if (/分身/.test(part) && /^(?:看到|获取|知道|访问|可见|引用|复述|使用)/.test(action)) return true
    if (/分身/.test(action) && /复述|引用|讨论|看|提起|提到|传|同步|转|放|说|讲/.test(action)) return true
    if (destination.test(part) && /入库|存档/.test(action)) return true
  }
  return false
}

export function restricted(text: unknown): boolean {
  if (typeof text !== 'string') return false
  const compact = text.replace(/[\s\u200B-\u200D\uFEFF]/g, '')
  return /私聊|私密|保密|(?:私人|机密)(?:的|资料|信息|内容|文件|数据|材料|事项|消息|对话|报告|[。！？，；：,.]|$)/.test(compact) ||
    /[仅只](?:能|可)?(?:限于?|供|留在|用于|在|给)?(?:本[次轮]?|这[一段个次]?|当前|此)的?(?:回合|会话|轮|对话|聊天|窗口|分身|消息|使用|里用|里看|里说)/.test(compact) ||
    /[只仅](?:发给|给|限|供|让|留给|在)(?:你我|我俩|咱俩|本人)|[只仅](?:发给|给|限|供|让)(?:你|我)|[只仅](?:留在|限于|在)(?:这里|此处)/.test(compact) ||
    compact.split(/[。！？；;!?]/).some(sentence => sentence.split(/[，,]/).some(limitsSharing)) ||
    /(?:do\s+not|don't|never)\s+(?:share|forward|sync|remember|store|save|copy)|private\s+(?:chat|session)|this\s+(?:turn|session|conversation)\s+only/i.test(text)
}

// 只在这一轮的内存中保留尚未断句的末尾，兼顾被拆成多条的限制。
// 一旦限用，后续的普通回复不能再把这轮恢复为公开。归档重建也用同一判断。
export class SharingScope {
  limited = false
  private tail = ''

  observe(text: unknown, reply = true): boolean {
    if (!this.limited && typeof text === 'string') {
      const combined = reply ? this.tail + text : text
      this.limited = restricted(text) || (combined !== text && restricted(combined))
      this.tail = reply && !this.limited ? combined.slice(-256).split(/[。！？；;!?]/).at(-1)! : ''
    }
    return this.limited
  }
}

function taskText(task: TaskRecord) {
  return [task.标题, task.交代, task.内容, task.结果, task.待续, task.等老板定, task.验收页,
    task.重启前?.题面, task.重启前?.待续, ...(task.经过 ?? []).map(row => row.文本),
    ...(task.进度记录 ?? []).map(row => row.一句)].filter(Boolean)
}

// 读取时总查当前依据。保存时只处理变化的文字，旧限用文字被覆盖时也不得恢复共享。
export function restrictedTask(task: TaskRecord, previous?: TaskRecord): boolean {
  if (task.接续限用 || previous?.接续限用) return true
  const current = taskText(task)
  if (!previous) return current.some(restricted)
  const prior = taskText(previous)
  if (current.length === prior.length && current.every((x, i) => x === prior[i])) return false
  return current.some(restricted) || prior.some(restricted)
}

export function questionKey(question?: LogEntry): string {
  return digest(question ? [question.序号, question.时间, question.内容] : ['独立交付'])
}
