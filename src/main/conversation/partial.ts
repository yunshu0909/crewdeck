import fs from 'node:fs'
import path from 'node:path'
import { appendEntry } from './log'
import { redact } from './redact'

interface PartialFile {
  身份?: string
  话?: string[]
  命令?: Array<{ 种类?: string; 标题?: string }>
  /** 内部轮已说完、但没能写进对话的正文，补记时不用加「没说完」。 */
  汇报?: string[]
}

function save(file: string, data: PartialFile): void {
  const temp = file + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

/** 文稿持续不可写时，下一轮的汇报不能覆盖上一轮。 */
export function backupReport(file: string, 身份: string, words: string[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const previous: PartialFile = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  const saved = previous.身份 === 身份 ? previous : {}
  save(file, { ...saved, 身份, 汇报: [...(saved.汇报 ?? []), ...words.map(t => redact(t))] })
}

/** 静默轮不会走公开补记。开工时还有这位员工的汇报压在备份里，本轮不能代它销账。 */
export function hasPendingReport(file: string, identity: string): boolean {
  try {
    const left: PartialFile = JSON.parse(fs.readFileSync(file, 'utf8'))
    return left.身份 === identity && !!left.汇报?.length
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT' // 读不清时也不确认已交代
  }
}

/** 说完了却还没记下的几段：逐段记，一段没记成不耽误下一段。返回是不是都记下了。 */
export function logRest(id: string, words: Iterable<string>, write: (text: string) => void): boolean {
  let all = true
  for (const text of words) {
    try {
      write(text)
    } catch (err) {
      all = false
      console.error(`[crewdeck] ${id} 最后一句没记下：${(err as Error).message}`)
    }
  }
  return all
}

export function recoverPartialFile(file: string, dir: string, identity: string): void {
  let left: PartialFile
  try {
    left = JSON.parse(fs.readFileSync(file, 'utf8'))
    const stale = left.身份 === undefined
      ? fs.statSync(file).mtimeMs < fs.statSync(dir).birthtimeMs
      : left.身份 !== identity
    if (stale) {
      fs.rmSync(file, { force: true })
      return
    }
  } catch {
    return
  }
  // 先把备份挪开。状态目录写不进去就先不补，免得每次都重复补一遍。
  const taking = file + '.补记中'
  try {
    fs.renameSync(file, taking)
  } catch (err) {
    if (left.汇报?.length) throw err // 不让下一轮公开对话覆盖还未补记的汇报
    return
  }
  try {
    for (const t of left.话 ?? []) if (typeof t === 'string' && t.trim()) appendEntry(dir, '员工', `${t}（没说完）`)
    for (const c of left.命令 ?? []) appendEntry(dir, '过程', { 种类: c.种类 ?? '其他', 标题: c.标题 ?? '', 结果: '没跑完' })
    const reports = left.汇报 ?? []
    for (const [i, text] of reports.entries()) {
      if (typeof text === 'string' && text.trim()) appendEntry(dir, '员工', text)
      // 恢复到一半又写不进时，只放回还欠的那几段。
      if (i + 1 < reports.length) save(taking, { 身份: identity, 汇报: reports.slice(i + 1) })
    }
  } catch (err) {
    fs.renameSync(taking, file)
    throw err
  }
  fs.rmSync(taking, { force: true })
}
