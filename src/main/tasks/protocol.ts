import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { maskKeys } from '../api-keys/mask'
import { redact } from '../conversation/redact'
import { safePath } from '../employees/writer'
import type { BrainId } from '../../shared/types'
import { pickName } from './pick-name'
import { resolveHelper } from '../helpers/roster'
import { viewablePage } from './pages'
import { leakedField, type DraftGuard } from './leaks'

const BRAINS: readonly BrainId[] = ['claude', 'codex', 'dsh', 'agy']

export const POSTS = '活/投稿'
export const LEDGER = '活/台账.json'
export const verdictFile = (uuid: string) => `活/${uuid}/结案.json`

export type TaskMode = '只读' | '会改'
export type CommandDraft = { 操作: '跑命令'; 种类: string; 标题: string; 命令: string; 目录?: string }
export type Draft =
  | CommandDraft
  | { 操作: '派出'; 标题: string; 交代: string; 方式: TaskMode; 目录?: string; 接替编号?: number; 大脑?: BrainId; 模型?: string; 思考?: string }
  | { 操作: '接着说'; 编号: number; 内容: string }
  | { 操作: '等老板定'; 编号: number; 内容?: string }
  | { 操作: '撤掉'; 编号: number }
  /** 员工替某件活报一句进度（和帮手自己报的一起按时间取最新）。 */
  | { 操作: '进度'; 编号: number; 内容: string }
  /** 员工自己核对、收尾了某件被打断或卡住的活：一句结果，可带本机验收页。 */
  | { 操作: '做完'; 编号: number; 结果: string; 验收页?: string }
  /** 员工已经向老板汇报了这件（做完、卡住、撤掉）：老板下一次发话时托盘收起。 */
  | { 操作: '已交代'; 编号: number }
export type Verdict = {
  结案: '做完' | '等员工回答' | '卡住'
  内容: string
  /** 帮手明写的一句话结果（托盘「做完」那行直接显示）；没写或写坏就没有。 */
  结果?: string
  /** 帮手明写的验收页（本机 HTML 的绝对路径，托盘按钮直接打开）；没写或写坏就没有。 */
  验收页?: string
}
export type Submission = { file: string; draft: Draft } | { file: string; title?: string; error: string; 操作?: '做完'; 编号?: number }

const LIMIT = 32 * 1024

/** 先校验文件，再限量读一份。链接、目录、管道和过大的稿件都不能接单。 */
export function readDraft(dir: string, rel: string, checkVersion = true): Record<string, unknown> {
  const p = safePath(dir, rel)
  const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1) throw new Error('稿件须为普通文件')
    if (info.size > LIMIT) throw new Error('稿件超过 32 KiB')
    const buf = Buffer.alloc(LIMIT + 1)
    const n = fs.readSync(fd, buf)
    if (n > LIMIT) throw new Error('稿件超过 32 KiB')
    let value: unknown
    try {
      value = JSON.parse(buf.toString('utf8', 0, n))
    } catch {
      throw new Error('稿件不是有效 JSON')
    }
    if (!value || typeof value !== 'object') throw new Error('稿件不是有效 JSON 对象')
    // 收稿时先不卡版本：版本写错的「做完」稿也要认出它想收哪件，免得配套的已交代绕过失败检查
    if (checkVersion && (value as { 版本?: unknown }).版本 !== 1) {
      throw new Error('稿件版本须为 1')
    }
    return value as Record<string, unknown>
  } finally {
    fs.closeSync(fd)
  }
}

function text(x: unknown, name: string, max = 4000, unicode = false): string {
  if (typeof x !== 'string' || !x.trim() || (unicode ? Array.from(x.trim()).length : x.trim().length) > max) {
    throw new Error(`${name}须为 1 到 ${max} 字`)
  }
  return x.trim()
}

function draftOf(x: Record<string, unknown>, ownerDir: string, scrub?: (s: string) => string): Draft {
  if (x.操作 === '跑命令') {
    const 种类 = text(x.种类, '种类', 8, true)
    const 标题 = text(x.标题, '标题', 60, true)
    if (typeof x.命令 !== 'string' || !x.命令.trim() || x.命令.includes('\0')) throw new Error('命令须为非空文字，不能含空字符')
    const 目录 = x.目录 === undefined ? undefined : text(x.目录, '目录', LIMIT)
    if (目录 && (!path.isAbsolute(目录) || 目录.includes('\0'))) throw new Error('目录须为绝对路径')
    return { 操作: x.操作, 种类, 标题, 命令: x.命令, 目录 }
  }
  if (x.操作 === '派出') {
    if (x.方式 !== '只读' && x.方式 !== '会改') throw new Error('方式须为「只读」或「会改」')
    const draft: Draft = { 操作: x.操作, 标题: text(x.标题, '标题', 80), 交代: text(x.交代, '交代'), 方式: x.方式 }
    if (x.目录 !== undefined) {
      const dir = text(x.目录, '目录', 1000)
      if (!path.isAbsolute(dir)) throw new Error('目录须为绝对路径')
      draft.目录 = path.normalize(dir)
    }
    if (x.接替编号 !== undefined) {
      const n = x.接替编号
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw new Error('接替编号须为正整数')
      draft.接替编号 = n
    }
    // 在原有字段校验前展开，台账和续做只认这次收稿确定的值。
    x = resolveHelper(ownerDir, x, scrub)
    if (x.大脑 !== undefined) {
      if (typeof x.大脑 !== 'string' || !BRAINS.includes(x.大脑 as BrainId)) throw new Error('大脑只认 claude、codex、dsh、agy')
      draft.大脑 = x.大脑 as BrainId
    }
    // 点名用哪个模型（可带思考等级）：这里只挡乱写的，列没列着等帮手开工时按那家报的列表原样比
    if (x.模型 !== undefined) draft.模型 = pickName(x.模型, '模型')
    if (x.思考 !== undefined) {
      if (draft.模型 === undefined) throw new Error('写「思考」要同时写「模型」')
      draft.思考 = pickName(x.思考, '思考')
    }
    return draft
  }
  if (x.操作 !== '接着说' && x.操作 !== '撤掉' && x.操作 !== '等老板定' && x.操作 !== '进度' && x.操作 !== '已交代' && x.操作 !== '做完') {
    throw new Error('操作须为「跑命令」「派出」「接着说」「等老板定」「撤掉」「进度」「已交代」或「做完」')
  }
  const n = x.编号
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw new Error('编号须为正整数')
  if (x.操作 === '撤掉' || x.操作 === '已交代') return { 操作: x.操作, 编号: n }
  if (x.操作 === '进度') return { 操作: x.操作, 编号: n, 内容: text(x.内容, '内容', 200) }
  if (x.操作 === '做完') {
    const 结果 = text(x.结果, '结果', 400)
    // 验收页只在写明时校验；和托盘同一个判断，免得收了稿却打不开
    if (x.验收页 === undefined) return { 操作: '做完', 编号: n, 结果 }
    const page = text(x.验收页, '验收页', 1000)
    if (!path.isAbsolute(page)) throw new Error('验收页须为本机绝对路径')
    if (!viewablePage(page)) throw new Error('验收页须为本机现在能打开的普通 .html 文件')
    return { 操作: '做完', 编号: n, 结果, 验收页: page }
  }
  if (x.操作 === '等老板定') {
    return { 操作: x.操作, 编号: n, ...(x.内容 !== undefined ? { 内容: text(x.内容, '内容') } : {}) }
  }
  return { 操作: x.操作, 编号: n, 内容: text(x.内容, '内容') }
}

function postNames(dir: string): string[] {
  const posts = path.dirname(safePath(dir, `${POSTS}/稿件`, { makeParents: true }))
  return fs.readdirSync(posts).filter((name) => name.endsWith('.json')).sort()
}

export function clearPosts(dir: string): void {
  for (const name of postNames(dir)) {
    const file = path.join(dir, POSTS, name)
    if (!fs.lstatSync(file).isDirectory()) fs.rmSync(file, { force: true })
  }
}

/** 收过的稿里还留着老板答过的保密值：当场删，不等下一轮清。不带的照旧留着。 */
export function dropLeaks(dir: string, guard: DraftGuard): void {
  let names: string[] = []
  try { names = postNames(dir) } catch { /* 收件夹打不开，没东西可删 */ }
  for (const name of names) {
    try {
      const p = safePath(dir, `${POSTS}/${name}`)
      const found = fs.lstatSync(p).isFile() && leaking(name, fs.readFileSync(p, 'utf8'), guard)
      if (found) fs.rmSync(p, { force: true })
    } catch { /* 读不了：下一轮照旧清 */ }
  }
}

/** 帮手的结案里带着的，换成遮过的那份，不删：台账没写进去时，结果只剩这里有。 */
export function maskVerdict(dir: string, guard: DraftGuard, uuid: string): void {
  try {
    const p = safePath(dir, verdictFile(uuid))
    if (!fs.lstatSync(p).isFile()) return
    const raw = fs.readFileSync(p, 'utf8')
    if (!leaking('', raw, guard)) return
    let safe: string
    try { safe = JSON.stringify(JSON.parse(raw, (_key, v: unknown) => typeof v === 'string' ? guard.clean(v) : v), null, 2) } catch { safe = guard.clean(raw) }
    const tmp = safePath(dir, `活/${uuid}/.结案-${crypto.randomUUID()}.tmp`)
    try {
      fs.writeFileSync(tmp, safe, { mode: 0o600, flag: 'wx' })
      fs.renameSync(tmp, p)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  } catch { /* 没写结案，或这会儿写不进去：留着原样，不弄丢结果 */ }
}

/** 口令可能是转义着写的，解开再看一遍；写坏了解不开就只看原文。 */
function leaking(name: string, raw: string, guard: DraftGuard): boolean {
  const said = [name, raw]
  try { JSON.parse(raw, (_key, v: unknown) => { if (typeof v === 'string') said.push(v); return v }) } catch { /* 只看原文 */ }
  // 稿和结案这时都用完了，遮掉、删掉不耽误干活，所以提到工作目录的也算
  const text = said.join('\n')
  return guard.clean(text) !== maskKeys(text)
}

/** 一轮的稿件不设份数上限（老板 2026-12-07 定）：每份都限 32 KiB、单份校验、同轮重复只收一份，下轮清掉；老板不在时自己派也不设件数（老板 2026-12-28 定）。 */
export function readPosts(dir: string, ownerDir = dir, scrub?: (s: string) => string, guard?: DraftGuard): Submission[] {
  const files = postNames(dir)
  const out: Submission[] = []
  const seen = new Set<string>()
  for (const file of files) {
    let title: string | undefined
    let intent: { 操作: '做完'; 编号: number } | undefined
    try {
      const value = readDraft(dir, path.join(POSTS, file), false)
      if (typeof value.标题 === 'string' && value.标题.trim()) title = redact((guard?.clean(value.标题.trim()) ?? value.标题.trim()).slice(0, 80))
      // 做完稿本身没校验过时，也记下它想收哪件：同轮跟着的「已交代」要靠它配套
      if (value.操作 === '做完' && Number.isSafeInteger(value.编号) && (value.编号 as number) > 0) {
        intent = { 操作: '做完', 编号: value.编号 as number }
      }
      if (value.版本 !== 1) throw new Error('稿件版本须为 1')
      const leaked = guard && leakedField(value, guard)
      if (leaked) {
        if (value.操作 === '接着说') title = `给编号 ${Number(value.编号)} 的「接着说」`
        throw new Error(`「${leaked}」里有老板在保密题里填过的字，这份没接，稿件已删。换个说法重投；真要用到它，请老板存成密钥，写 $变量名`)
      }
      const draft = draftOf(value, ownerDir, scrub)
      const fingerprint = JSON.stringify(draft)
      if (seen.has(fingerprint)) continue
      seen.add(fingerprint)
      out.push({ file, draft })
    } catch (error) {
      const message = (error as NodeJS.ErrnoException).code ? '稿件读不了' : (error as Error).message
      out.push({ file: redact(file), title, error: redact(message), ...(intent ?? {}) })
    }
  }
  return out
}

export function clearVerdict(dir: string, uuid: string): void {
  fs.rmSync(safePath(dir, verdictFile(uuid), { makeParents: true }), { force: true })
}

/** 可选的一句结果：不是字符串、空的、太长的都当没写（不因此退掉整份结案）。 */
function optionalText(x: unknown, max: number): string | undefined {
  if (typeof x !== 'string') return undefined
  const v = x.trim()
  return v && v.length <= max ? v : undefined
}

/** 可选的验收页：只认本机绝对路径；后缀和文件在托盘那边按能不能打开来判（字段写了就不再退回正文猜）。 */
function optionalPage(x: unknown): string | undefined {
  const v = optionalText(x, 1000)
  return v && path.isAbsolute(v) ? v : undefined
}

export function readVerdict(dir: string, uuid: string): Verdict | undefined {
  try {
    const x = readDraft(dir, verdictFile(uuid))
    if (x.结案 === '做完' || x.结案 === '等员工回答' || x.结案 === '卡住') {
      const 结果 = optionalText(x.结果, 400)
      const 验收页 = optionalPage(x.验收页)
      return {
        结案: x.结案,
        内容: redact(text(x.内容, '内容')),
        ...(结果 ? { 结果: redact(结果) } : {}),
        ...(验收页 ? { 验收页 } : {})
      }
    }
  } catch {
    // 无有效结案时，由这一轮的档案提供推断。
  }
}
