import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { GuardChange, GuardState } from '../../shared/types'
import { redact } from '../conversation/redact'
import { employeeDirOf, type Place } from '../paths'

// 「只有你能改」的文件：员工.json、我是谁.md、方法/ 下所有文件。
// 你确认过的版本（哈希 + 原文）存在 Crewdeck 自己的状态目录，不在员工文件夹里。

const TEXT_LIMIT = 256 * 1024

interface Snapshot {
  文件夹: string
  时间: string
  文件: Record<string, { 哈希: string; 原文?: string }>
}

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex')

export function userOnlyFiles(dir: string): string[] {
  const out = ['员工.json', '我是谁.md'].filter((f) => isPlainFile(path.join(dir, f)))
  const methods = path.join(dir, '方法')
  if (isDir(methods)) {
    for (const f of (fs.readdirSync(methods, { recursive: true }) as string[]).sort()) {
      if (isPlainFile(path.join(methods, f))) out.push(path.join('方法', f).split(path.sep).join('/'))
    }
  }
  return out
}

function isPlainFile(p: string): boolean {
  try {
    const st = fs.lstatSync(p)
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}
function isDir(p: string): boolean {
  try {
    const st = fs.lstatSync(p)
    return st.isDirectory() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

function scan(dir: string): Snapshot['文件'] {
  const out: Snapshot['文件'] = {}
  for (const rel of userOnlyFiles(dir)) {
    const buf = fs.readFileSync(path.join(dir, rel))
    const text = buf.length <= TEXT_LIMIT ? buf.toString('utf8') : undefined
    const isText = text !== undefined && !text.includes('\u0000') && Buffer.from(text, 'utf8').equals(buf)
    // 哈希用原始字节；存下和拿去展示的原文先打码，免得钥匙多一份明文副本
    out[rel] = { 哈希: sha(buf), ...(isText ? { 原文: redact(text) } : {}) }
  }
  return out
}

function snapshotFile(place: Place, dir: string): string {
  const real = fs.realpathSync(dir)
  return path.join(place.state, '确认过', `${sha(real).slice(0, 32)}.json`)
}

function load(place: Place, dir: string): Snapshot | undefined {
  try {
    const s = JSON.parse(fs.readFileSync(snapshotFile(place, dir), 'utf8')) as Snapshot
    if (!s || typeof s !== 'object' || !s.文件 || typeof s.文件 !== 'object' || Array.isArray(s.文件)) return undefined
    if (s.文件夹 !== fs.realpathSync(dir)) return undefined
    for (const v of Object.values(s.文件)) {
      if (!v || typeof v !== 'object' || typeof v.哈希 !== 'string') return undefined
      if (v.原文 !== undefined && typeof v.原文 !== 'string') return undefined
    }
    return s
  } catch {
    return undefined
  }
}

/** 一份「现在这些文件长什么样」的凭据：你看对照时的版本。点「用新的」时带回来，对不上就不算。 */
export function tokenOf(files: Snapshot['文件']): string {
  return sha(JSON.stringify(Object.entries(files).map(([k, v]) => [k, v.哈希]).sort()))
}

export function checkGuard(place: Place, id: string): GuardState & { 凭据: string } {
  const dir = employeeDirOf(place, id)
  const now = scan(dir)
  const 凭据 = tokenOf(now)
  const saved = load(place, dir)
  if (!saved) return { 状态: '新来的', 文件: Object.keys(now), 凭据 }
  const changes: GuardChange[] = []
  for (const [rel, cur] of Object.entries(now)) {
    const old = saved.文件[rel]
    if (!old) changes.push({ 文件: rel, 怎么变: '新加', ...(cur.原文 !== undefined ? { 之后: cur.原文 } : {}) })
    else if (old.哈希 !== cur.哈希)
      changes.push({
        文件: rel,
        怎么变: '改了',
        ...(old.原文 !== undefined ? { 之前: old.原文 } : {}),
        ...(cur.原文 !== undefined ? { 之后: cur.原文 } : {})
      })
  }
  for (const [rel, old] of Object.entries(saved.文件)) {
    if (!now[rel]) changes.push({ 文件: rel, 怎么变: '删了', ...(old.原文 !== undefined ? { 之前: old.原文 } : {}) })
  }
  if (!changes.length) return { 状态: '一致', 凭据 }
  return { 状态: '改过', 变化: changes, 凭据 }
}

/**
 * 你点了「用这些 / 用新的」。带了凭据的，凭据要和磁盘上现在的一致（防止你看完到点下去之间又被改了）。
 */
export function acceptGuard(place: Place, id: string, 凭据?: string): void {
  const dir = employeeDirOf(place, id)
  const files = scan(dir)
  if (凭据 !== undefined && 凭据 !== tokenOf(files)) throw new Error('你看过之后这些文件又被改过了，请重新看一遍')
  const snap: Snapshot = { 文件夹: fs.realpathSync(dir), 时间: new Date().toISOString(), 文件: files }
  const file = snapshotFile(place, dir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(snap), { flag: 'wx' })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/** 资料面板只认下从已过目原文生成的新版本。过目记录写失败时还原原件。 */
export function writeReviewedConfig(place: Place, id: string, before: string, text: string): void {
  const dir = employeeDirOf(place, id)
  const file = path.join(dir, '员工.json')
  const saved = load(place, dir)
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || !(stat.mode & 0o222)) throw new Error('员工.json 写不进去')
  if (saved?.文件['员工.json']?.哈希 !== sha(before)) throw new Error('设定有变化，先在对话里看一眼')
  const tmp = `${file}.${crypto.randomUUID()}.tmp`
  const backup = tmp + '.old'
  let keepBackup = false
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: stat.mode & 0o777 })
    fs.chmodSync(tmp, stat.mode & 0o777)
    if (fs.readFileSync(tmp, 'utf8') !== text) throw new Error('员工.json 写入不完整')
    if (checkGuard(place, id).凭据 !== tokenOf(saved.文件)) throw new Error('设定有变化，先在对话里看一眼')
    fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL)
    fs.renameSync(tmp, file)
    try {
      saved.文件['员工.json'] = { 哈希: sha(text) }
      acceptGuard(place, id, tokenOf(saved.文件))
    } catch (error) {
      // 不覆盖本次保存之后发生的外部修改。连回退也失败时留下原件供恢复。
      keepBackup = true
      if (fs.readFileSync(file, 'utf8') === text) fs.renameSync(backup, file)
      keepBackup = false
      throw error
    }
  } finally {
    fs.rmSync(tmp, { force: true })
    if (!keepBackup) fs.rmSync(backup, { force: true })
  }
}

/** 员工删了：你确认过的那一版不留（拖回来要重新看一眼）。dir 用删之前算好的真实路径。 */
export function forgetGuard(place: Place, realDir: string): void {
  fs.rmSync(path.join(place.state, '确认过', `${sha(realDir).slice(0, 32)}.json`), { force: true })
}
