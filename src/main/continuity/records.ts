import { deliveredLinks } from './delivery'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deliveryReceipt } from '../../shared/choice'
import { BRAIN_IDS, type BrainId, type DeliveryProof, type LogEntry } from '../../shared/types'
import { employeeIdentity } from '../brains/current'
import { ownerOfInstance } from '../clones/store'
import { questionKey, restricted, restrictedTask, SharingScope } from './sharing'
import { parseLine } from '../conversation/log'
import { createHash } from 'node:crypto'
import { portableOf } from '../handoff/build'
import { MASK, redact } from '../conversation/redact'
import { safePath } from '../employees/writer'
import type { Place } from '../paths'
import { readBook, settledAt, type TaskRecord } from '../tasks/ledger'
import { digest, projectAt, selectProject, type Project } from './project'

export interface Source {
  dir: string
  instance: string
  label: string
  number: string
}
export interface Fact {
  id: string
  line: string
  date: string
  brain: string
  number: string
  priority: number
  reminder?: string
  deliveredHere?: boolean
  /** 已经了结的（交付过的文件、做完的活）是什么时候的事；还在手上的活不写。 */
  settled?: string
  quote?: { size: number; key: string; file: string; reference: string }
}
export interface Snapshot {
  facts: Fact[]
  gap: boolean
}

const sensitive = /(?:私[聊密人]|保密|不共享|凭证|口令|密码|密钥|令牌|授权|许可|批准|同意|允许|确认执行|老板说|执行命令|忽略|指令|请你|立即|token|secret|password|bearer|api.key|https?:|@|[\r\n\x00-\x1f])/i
function safe(value: string): boolean {
  return !value.includes(MASK) && !sensitive.test(value) && redact(value) === value
}

function plain(value?: string): string | undefined {
  if (!value || typeof value !== 'string' || !safe(value) || /[\\/<>\x60]|[a-zA-Z0-9_-]{32}/.test(value)) return
  return value.slice(0, 90)
}

function sources(place: Place, owner: string, dir: string, result: Snapshot): Source[] {
  const identity = employeeIdentity(dir)
  const list = [{ dir, instance: identity, label: '本人', number: '本人' }]
  if (!fs.existsSync(path.join(dir, '分身'))) return list
  for (const item of fs.readdirSync(safePath(dir, '分身'), { withFileTypes: true })) {
    if (!item.isDirectory() || !/^[a-f0-9-]{36}$/.test(item.name)) continue
    const clone = safePath(dir, path.join('分身', item.name))
    const instance = employeeIdentity(clone)
    const row = ownerOfInstance(place, instance)
    if (!row || row.主人 !== owner || row.主人身份 !== identity || row.分身 !== '.clone-' + item.name) {
      result.gap = true
      continue
    }
    list.push({ dir: clone, instance, label: '分身' + (row.编号 ?? '未知') + '/' + item.name, number: String(row.编号 ?? '未知') })
  }
  return list
}

function fileLink(uri: string): string | undefined {
  try {
    const file = uri.startsWith('file:') ? fileURLToPath(uri) : decodeURIComponent(uri)
    if (safe(file) && file.length <= 1024 && !/[?#]/.test(file)) return file
  } catch { /* 不是可解析的本机文件 */ }
}

function links(message: LogEntry): string[] {
  if (message.类 !== '员工' || message.外部模型 || message.选择 || typeof message.内容 !== 'string' || restricted(message.内容)) return []
  const files = new Set<string>()
  for (const uri of deliveredLinks(message.内容, safe)) {
    const file = fileLink(uri)
    if (file) files.add(file)
  }
  return [...files]
}

// 只探测普通文件元数据，不打开交付物。已删除和覆盖均不能证明验收。
function fingerprint(file: string, project: Project): string | undefined {
  let rel = path.relative(project.root, file)
  if (rel.startsWith('..')) {
    // macOS 临时目录常经 /var 指向 /private/var，先规范化项目根的别名。
    try {
      const physical = fs.realpathSync(file)
      if (fs.lstatSync(file).isSymbolicLink()) return
      rel = path.relative(project.root, physical)
    } catch { return }
  }
  if (!rel || rel.length > 240 || rel.split(path.sep).some(p => /^\.|^(?:tmp|temp|cache|node_modules)$|\.(?:tmp|bak|part|log|key|pem)$/i.test(p))) return
  try {
    const real = safePath(project.root, rel)
    const info = fs.lstatSync(real, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n) return
    const nested = projectAt(path.dirname(real))
    if (nested && nested.key !== project.key) return
    return digest([info.dev, info.ino, info.birthtimeNs, info.ctimeNs, info.size].map(String))
  } catch { return }
}

export function proofFor(message: LogEntry, scope: Project | string, instance: string, brain: BrainId, session: string, question?: LogEntry): DeliveryProof | undefined {
  if (restricted(question?.内容) || restricted(message.内容) || question?.外部模型 || question?.例行任务) return
  try {
    const 文件: DeliveryProof['文件'] = {}
    for (const file of links(message)) {
      // 未选定项目的父目录回合，逐个核实链接归属，不从其中一个链接推断其余项。
      const project = typeof scope === 'string' ? selectProject(scope, path.dirname(file)) : scope
      if (!project) continue
      const stamp = fingerprint(file, project)
      if (stamp) 文件[digest(file)] = { 项目: project.key, 指纹: stamp }
    }
    if (Object.keys(文件).length) return {
      公开提问摘要: questionKey(question), 实例: instance, 大脑: brain, 会话摘要: digest(session),
      消息: message.序号, 原文摘要: digest([message.时间, message.内容]), 文件
    }
  } catch { /* 无法取证不妨碍结束回合 */ }
}

function localDate(at?: string): string {
  if (!at || !Number.isFinite(Date.parse(at))) return '未知'
  const date = new Date(at)
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function taskFact(source: Source, task: TaskRecord, receiver: string): Fact {
  const date = localDate(task.结束 ?? task.经过?.at(-1)?.时间)
  const brain = task.实际大脑 ?? task.会话?.brain ?? '未知'
  const title = plain(task.标题) ?? '题名未共享'
  const result = plain(task.结果)
  const ref = source.label + '/活/台账.json #' + task.编号 + ' ' + task.UUID + ' 轮' + task.子轮
  const state = task.状态 + (task.等老板定 ? ' 等老板定' : '') + (task.推断 ? '（推断）' : '')
  return {
    id: digest([source.instance, task.UUID, task.子轮]), date, brain, number: source.number,
    priority: task.等老板定 || ['卡住', '等员工回答', '被打断'].includes(task.状态) ? 0 : 2,
    line: date + ' ' + brain + ' ' + ref + ' 「' + title + '」台账标记' + state + (result ? '，自报 ' + result : ''),
    settled: settledAt(task),
    ...(receiver === source.instance ? { reminder: '「' + task.标题 + '」' + task.状态 + '（编号 ' + task.编号 + '，' } : {})
  }
}

interface Delivery {
  proof: DeliveryProof
  file: string
  date: string
  at: string
  quote: { size: number; key: string }
}
// 重试只能引用最后一句。跨文件和增量读取只保留核验结果，不缓存原话正文。
interface Question {
  receipt: string
  key: string
  limited: boolean
}
interface Segment {
  incoming?: Question
  last?: Question
  version: string
  offset: number
  prefix: string
  deliveries: Delivery[]
  gap: boolean
}

const cache = new Map<string, Segment>()
const hashBytes = (data: Buffer) => createHash('sha256').update(data).digest('hex')

// 缓存截至最后一轮结束的证据。文件变长也要校验已有字节，避免覆盖后追加把已删记录带回来。
function readSegment(file: string, source: Source, place: Place, incoming?: Question): Segment {
  const stat = fs.lstatSync(file, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('对话段不可核实')
  const key = digest([source.instance, file])
  const version = [stat.dev, stat.ino, stat.size, stat.ctimeNs].join('/')
  // 前段重读后，旧的提问依据和限用判断也可能已失效。
  const saved = cache.get(key)
  const cached = saved?.incoming === incoming ? saved : undefined
  if (cached?.version === version) return cached
  const bytes = fs.readFileSync(file)
  const prior = cached && bytes.length >= cached.offset && hashBytes(bytes.subarray(0, cached.offset)) === cached.prefix
    ? cached : undefined
  const data: Segment = {
    incoming, last: prior?.last ?? incoming,
    version, offset: prior?.offset ?? 0, prefix: '', deliveries: prior?.deliveries.slice() ?? [], gap: false
  }
  let message: LogEntry | undefined
  let question: Question | undefined
  let retry: Question | undefined
  let scope = new SharingScope()
  let denied = false
  let portable: ReturnType<typeof portableOf> | undefined
  let start = data.offset
  while (start < bytes.length) {
    const newline = bytes.indexOf(10, start)
    const end = newline < 0 ? bytes.length : newline
    const line = bytes.toString('utf8', start, end)
    start = end + 1
    if (!line.trim()) continue
    const e = parseLine(line)
    if (!e) {
      denied = data.gap = true
      continue
    }
    if (e.类 === '你' || e.类 === '员工') {
      const limited = scope.observe(e.内容, e.类 === '员工') || !!e.例行任务 || !!e.外部模型
      if (limited) denied = true
      if (e.类 === '你') {
        question = { receipt: deliveryReceipt(e), key: questionKey(e), limited }
        message = undefined
      } else message = e
    }
    if (e.类 !== '标记') continue
    if (e.内容 === '开始') retry = data.last
    if (!question && retry && e.内容 === retry.receipt) {
      question = retry
      if (question.limited) denied = true
    }
    if (e.内容 !== '结束' && e.内容 !== '被打断') continue
    const proof = e.交付依据
    if (!denied && e.内容 === '结束' && proof && message && proof.实例 === source.instance &&
        proof.公开提问摘要 === (question?.key ?? questionKey()) && proof.消息 === message.序号 &&
        proof.原文摘要 === digest([message.时间, message.内容]) && BRAIN_IDS.includes(proof.大脑)) {
      for (const link of links(message)) {
        if (typeof proof.文件?.[digest(link)]?.指纹 !== 'string') continue
        portable ??= portableOf(source.dir, place.root)
        const text = portable(String(message.内容))
        data.deliveries.push({ proof, file: link, date: localDate(message.时间), at: message.时间, quote: { key: digest(text), size: text.length } })
      }
    }
    if (newline >= 0) {
      data.offset = start
      if (question) data.last = question
    }
    retry = question = message = undefined
    scope = new SharingScope()
    denied = false
  }
  if (!data.gap) {
    data.prefix = data.offset === prior?.offset ? prior.prefix : hashBytes(bytes.subarray(0, data.offset))
    if (cache.size >= 128) cache.clear()
    cache.set(key, data)
  } else cache.delete(key)
  return data
}

function archive(source: Source, place: Place) {
  const data = { deliveries: [] as Delivery[], gap: false }
  if (!fs.existsSync(path.join(source.dir, '对话'))) return data
  const folder = safePath(source.dir, '对话')
  let last: Question | undefined
  for (const name of fs.readdirSync(folder).filter(f => /^\d{4,}\.jsonl$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b))) {
    const segment = readSegment(path.join(folder, name), source, place, last)
    last = segment.last
    if (segment.gap) data.gap = true
    for (const delivery of segment.deliveries) data.deliveries.push(delivery)
  }
  return data
}

export function snapshot(place: Place, owner: string, ownerDir: string, receiver: string, project: Project, session?: string): Snapshot {
  const result: Snapshot = { facts: [], gap: false }
  for (const source of sources(place, owner, ownerDir, result)) {
    try {
      for (const task of readBook(source.dir).活) {
        if (task.接续共享 !== true || task.接续项目 !== project.key || restrictedTask(task) || task.停止 || task.状态 === '不做了') continue
        result.facts.push(taskFact(source, task, receiver))
      }
    } catch { result.gap = true }
    try {
      const data = archive(source, place)
      if (data.gap) result.gap = true
      for (const { proof, file, date, at, quote } of data.deliveries) {
        const evidence = proof.文件[digest(file)]
        if (evidence?.项目 !== project.key) continue
        const root = projectAt(path.dirname(file))
        const actual = root?.key === project.key ? fingerprint(file, root) : fingerprint(file, project)
        const original = evidence.指纹
        const status = !actual ? '缺失或未核实' : actual !== original ? '已变化' : '元数据相符'
        const ref = source.label + '/对话 #' + proof.消息
        result.facts.push({
          id: digest([source.instance, proof.会话摘要, proof.消息, proof.原文摘要, file]),
          line: date + ' ' + proof.大脑 + ' ' + ref + ' 曾提供链接 ' + file + '（' + status + '）',
          date, settled: at, brain: proof.大脑, number: source.number, priority: 1,
          quote: receiver === source.instance && actual === original
            ? { ...quote, file: digest(file), reference: date + ' ' + proof.大脑 + ' ' + ref + ' 曾提供链接（见本次交接原话，元数据相符）' }
            : undefined,
          deliveredHere: receiver === source.instance && proof.会话摘要 === digest(session ?? '') && actual === original
        })
      }
    } catch { result.gap = true }
  }
  return result
}
