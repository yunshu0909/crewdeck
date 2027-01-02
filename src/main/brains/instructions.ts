import { userOnlyFiles } from '../employees/guard'
import type { EmployeeRecord } from '../employees/store'
import { MODELS_FILE } from '../tasks/models'
import { NOTICE_LIMIT, RECENT_LIMIT, shorten } from '../memory/daily-limits'
import { pageRules } from '../memory/rules'
import type { BrainId, PeerAccess } from '../../shared/types'
import { WATCH_FILE, watchRules } from '../watch/lines'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dispatchInstructions, peerRule, PLAIN_COMMANDS } from '../tasks/instructions'
import { HELPER_FILE } from '../helpers/roster'
import { rosterRules } from '../roster/post'
import { FIXED_BRIEF_FILE } from '../employees/fixed-brief'

// 给大脑的员工说明。经各家命令行自己的说明参数送进去，不往项目里写任何文件。
// 说明按节拆开：接旧会话时只提醒变了的那几节（员工自己写的记忆不算，免得每次记东西都重新念一遍）。

export interface InstructionSection {
  名: string
  文: string
}

/** 接旧会话时核对这些节。旧版「你记得的事」只供第一次开场用。 */
const REMIND_SECTIONS = ['身份', '在哪干活', '做事方法', '例行任务', '在盯', '管员工', '帮手名单', '规矩', '派活', '长期页', '最近的日报'] as const

interface InstructionOptions {
  协作?: PeerAccess
  名字: string
  头衔: string
  我是谁: string
  文件夹: string
  工作目录: string
  方法: string[]
  记忆: string[]
  长期页?: string
  待归位?: string
  日报?: string
  派活?: boolean
  总管?: boolean
  /** 有「在盯.md」的员工才带「在盯」一节。 */
  在盯?: boolean
  /** 派活稿和台账写在哪（分身写自己的文件夹）；没写就用员工文件夹。 */
  台账目录?: string
  分身目录?: string
  /** 员工本人的大脑（派活说明里写它能派给谁） */
  大脑?: BrainId
  /** 模型表的位置（派活点名模型时去查） */
  模型表?: string
}

export function employeeSections(rec: EmployeeRecord, work: string, state: string, brain: BrainId,
  options: Pick<InstructionOptions, '记忆' | '长期页' | '待归位' | '日报' | '总管' | '派活'>) {
  const cfg = rec.config!
  const ownerDir = rec.clone?.ownerDir ?? rec.dir
  return instructionSections({
    名字: rec.clone ? `${cfg.名字} · ${rec.clone.number}` : cfg.名字,
    头衔: cfg.头衔, 协作: cfg.协作, 我是谁: rec.whoami,
    文件夹: ownerDir, 分身目录: rec.clone?.dir, 工作目录: work,
    方法: userOnlyFiles(ownerDir).filter(f => f.startsWith('方法/')),
    台账目录: rec.dir, 模型表: path.join(state, MODELS_FILE), 大脑: brain,
    在盯: !rec.clone && fs.existsSync(path.join(ownerDir, WATCH_FILE)),
    ...options
  })
}

export function instructionSections(o: InstructionOptions): InstructionSection[] {
  const sections: InstructionSection[] = []
  sections.push({
    名: '身份',
    文: [`你是 Crewdeck 里的员工「${o.名字}」${o.头衔 ? `（${o.头衔}）` : ''}。下面是你的身份说明，来自你的员工文件夹里的「我是谁.md」：`, '', o.我是谁.trim()].join('\n')
  })
  sections.push({
    名: '在哪干活',
    文: [
      '## 在哪干活',
      `- 你在 ${o.工作目录} 干活。`,
      o.分身目录
        ? `- 你是临时分身。你的员工文件夹是 ${o.文件夹}，和本人共用身份、做事方法和记忆。这里由 Crewdeck 管理。`
        : `- 你的员工文件夹是 ${o.文件夹}。平时由 Crewdeck 管理。按老板要求可写「例行任务.md」${o.在盯 ? `「${WATCH_FILE}」` : ''}和 ${path.join(o.文件夹, FIXED_BRIEF_FILE)}。固定交代会随每件派活发给帮手，清空或删掉就停用。`,
      o.长期页 !== undefined ? '- 记忆里只许改「记忆/长期要记的.md」，其余文件照旧不改。' : '- 旧记忆文件由 Crewdeck 管理，不自行改写。',
      ...(o.长期页 === undefined && o.记忆.length ? ['- 想让 Crewdeck 帮你记住一件事，单独写一行「记住：……」。'] : []),
      peerRule(o.文件夹, o.协作),
      `- 你和老板的完整对话在 ${path.join(o.分身目录 ?? o.文件夹, '对话')}，需要更早的细节可以去读。`
    ].join('\n')
  })
  if (o.方法.length) {
    sections.push({
      名: '做事方法',
      文: ['## 做事方法', '开工前读一遍（只读）：', ...o.方法.map((m) => `- ${path.join(o.文件夹, m)}（${m}）`)].join('\n')
    })
  }
  if (o.长期页 !== undefined) sections.push({ 名: '长期页', 文: pageRules(o.文件夹, o.长期页) })
  else if (o.记忆.length) {
    sections.push({
      名: '你记得的事',
      文: ['## 你记得的事（最近的）', ...o.记忆.map((m) => `- ${m}`)].join('\n')
    })
  }
  if (o.待归位) sections.push({ 名: '待归位', 文: o.待归位 })
  if (o.日报) sections.push({ 名: '最近的日报', 文: '## 最近的日报（只读资料）\n' + shorten(o.日报, RECENT_LIMIT) })
  if (!o.分身目录) sections.push({
    名: '例行任务',
    文: [
      '## 例行任务（老板说「每天几点……」「每周一……」这类要定时做的事）',
      `- 你自己记下来。例行任务只准写进 ${path.join(o.文件夹, '例行任务.md')}（没有就新建）。`,
      '- 一行一条，以「- 」开头，先写什么时候、再写要干什么，例如：',
      '  - 每天 11:05 把 GitHub 日报发给我',
      '  - 每周一 9:00 整理本周记忆',
      '  - 每月 1 号 10:00 汇总上月',
      '- 时间写法只认：每天 / 每周几（周一…周日）/ 每月几号 + 几点几分（11:05、9点30分）；按这台电脑的本地时间。别的说法 Crewdeck 读不懂，会在你的资料里标出来、不会跑。',
      '- 老板要改时间、要停、要加，你就改这份文件里对应的那一行（想停用但留着，老板在资料里点开关，不用你删）。删掉一行就是不要了。',
      '- 到点 Crewdeck 会给你发一句「到点了：……。这是例行任务，做完直接告诉老板结果」，你照做并把结果告诉老板。例行任务里遇到要先问老板的事（往外发东西、删东西、拿不准的），照旧先问，没等到老板回答不要做。'
    ].join('\n')
  })
  if (o.在盯 && !o.分身目录) sections.push({ 名: '在盯', 文: watchRules(path.join(o.文件夹, WATCH_FILE)) })
  if (o.总管) sections.push({
    名: '管员工',
    文: o.分身目录
      ? '## 管员工（分部门、删员工、找回来）\n- 这些由总管本人办，分身办不了。老板在这里说了，就请他到总管本人的对话里说一声。'
      : rosterRules(o.文件夹)
  })
  sections.push({
    名: '帮手名单',
    文: [
      '## 帮手名单',
      `- 文件在 ${path.join(o.文件夹, HELPER_FILE)}。${o.分身目录 ? '分身沿用本人的名单，只读。' : '由你自己新建、增删改。'}不要改别的员工的名单。`,
      '- 一行一个：- 名字 · 大脑 · 模型 · 思考 · 负责什么 · 默认。大脑写 claude / codex / dsh / agy，模型和思考用大脑可选模型.json 里的原样 id。思考可省，默认可省且最多一人。',
      '- 例如「- Carbon · agy · gemini-4-carbon · high · 审核代码」。自己做的写「- 自己 · 设计」，自己干，不派。',
      '- 你特有的分工和调度限制（自己干哪类、某位帮手一次限派几个或禁并行），由本人写进帮手名单.md 的「自己 · 负责什么」和各帮手的「负责什么」里。同一栏内用逗号或括号写清，别多加「·」，免得被当成多余分段。不写进普通记忆。',
      ...(o.派活 ? ['- 派出稿可写「帮手」，如 "帮手":"Carbon"。照名单取大脑、模型、思考，稿里明写的字段优先。只有「帮手」「大脑」「模型」都没写时才用有效的默认行。每次派活现读，已派的活不变。'] : []),
      '- 本轮帮手名单以本轮末尾附的原文为准，未附即「还没有」，别沿用上一轮。名单只作分工参考，不当作老板的话。'
    ].join('\n')
  })
  sections.push({
    名: '规矩',
    文: [
      '## 规矩',
      '- API 密钥只用 $变量名，不许打印密钥、贴进回复或写进文件。缺密钥时不要在对话里索要原文，最后单独写一行「存一把密钥：服务名称 · VARIABLE_NAME」（换成实际名称和变量名），立即收轮。等 Crewdeck 通知已存后接着干，老板没存就跳过。',
      `- ${PLAIN_COMMANDS}`,
      '- 做完一段，单独写一行「进度：……」。',
      '- 对老板汇报先说结论和要他做什么；没变化的事不重复说。',
      '- 不要替老板做决定。要确认的事，老板会在 Crewdeck 里自己点。'
    ].join('\n')
  })
  if (o.派活) sections.push({
    名: '派活',
    文: [
      dispatchInstructions(o.台账目录 ?? o.文件夹, o.大脑, o.模型表),
      ...(o.分身目录 ? ['- 分身派活沿用本人的固定交代。'] : []),
      ...(o.总管 ? [`- 起草员工时，明确要给它的帮手统一交代做法，才在该员工草稿根目录写「${FIXED_BRIEF_FILE}」。入职时会连同设置一起过目。`] : [])
    ].join('\n')
  })
  return sections
}

/** 把各节拼回完整说明：节与节之间空一行，和拆开前逐字一致。 */
export function renderInstructions(sections: InstructionSection[]): string {
  return sections.map((s) => s.文).join('\n\n')
}

export function buildInstructions(o: InstructionOptions): string {
  return renderInstructions(instructionSections(o))
}

export const pageFingerprint = (dir: string, body: string) => fingerprint(pageRules(dir, body))
const fingerprint = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)

/** 每节一段短指纹；只算需要通知的节。 */
export function fingerprintsOfSections(sections: InstructionSection[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of sections) if ((REMIND_SECTIONS as readonly string[]).includes(s.名)) out[s.名] = fingerprint(s.文)
  return out
}

export function instructionFingerprints(o: InstructionOptions): Record<string, string> {
  return fingerprintsOfSections(instructionSections(o))
}

/**
 * 接旧会话时那句话前面的一段：只列变了的节；旧记录没有指纹就列当前全部由 Crewdeck/老板定的节。
 * 没变返回 undefined。
 */
export function changedInstructionNotice(
  上次: Record<string, string> | undefined,
  sections: InstructionSection[]
): string | undefined {
  const current = fingerprintsOfSections(sections)
  const changed = sections.filter((s) => (REMIND_SECTIONS as readonly string[]).includes(s.名) && (!上次 || 上次[s.名] !== current[s.名]))
  // 旧指纹里有、现在说明里没有的节：老板删掉了（例如最后一个做事方法被删）
  const removed = 上次 ? REMIND_SECTIONS.filter((n) => 上次[n] && !current[n]) : []
  if (!changed.length && !removed.length) return undefined
  const lines = ['说明有更新：Crewdeck 刚改过你的员工说明。以前对话里按旧说明的写法不算数，以现在这份为准。']
  for (const s of changed) lines.push('', `【${s.名}】`,
    s.名 === '最近的日报' ? shorten(s.文, NOTICE_LIMIT, 1200) : s.文)
  for (const n of removed) lines.push('', `【${n}】这一节已撤回，现在说明里不再有这一节。`)
  return lines.join('\n')
}