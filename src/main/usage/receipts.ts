import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Place } from '../paths'
import { appendSessionEntries, sessionEntry } from './ledger'
import type { LedgerEntry } from './types'

// 回执（#54）：员工通过包装脚本另起审核员（claude -p、codex exec）时，脚本把会话号写进这位员工的回执目录。
// 本机的 claude 是包装器，员工 Bash 起的东西不在大脑的进程树下，按进程认不到人；回执不靠进程树。
// 只读会话号，不读命令行、不读环境。

/** 大脑进程拿到的环境变量名：值是这位员工的回执目录。 */
export const RECEIPTS_ENV = 'CREWDECK_USAGE_RECEIPTS'

const BRAINS = new Set(['claude', 'codex'])
/** 只认标准 UUID 形状：别的写法（比如 subagents、项目目录名）会把不相干的会话文件归过来。 */
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** 一直坏着的回执过这么久就删，免得越攒越多。 */
const BAD_KEEP_MS = 60 * 60 * 1000
const MAX_BYTES = 4096
/** 每位员工每轮最多处理这么多份，多的下一轮再说，别把扫库拖到超时。 */
const MAX_PER_ROUND = 200
const LATE_MS = 60 * 60 * 1000
const OLD_MS = 365 * 24 * 60 * 60 * 1000

/** 这位员工的回执目录：用员工身份的摘要当名字，员工改名、删了又建同名的都不串账。 */
export function receiptsDir(place: Place, identity: string): string {
  return path.join(place.state, '用量', '回执', crypto.createHash('sha256').update(identity).digest('hex').slice(0, 16))
}

/** 给大脑的环境带上回执目录：总是返回新对象；没有目录时连外面继承来的同名变量也去掉，免得串到别人名下。 */
export function withReceipts(env: NodeJS.ProcessEnv, dir: string | undefined): NodeJS.ProcessEnv {
  const out = { ...env }
  delete out[RECEIPTS_ENV]
  if (dir) out[RECEIPTS_ENV] = dir
  return out
}

interface Receipt {
  大脑: 'claude' | 'codex'
  会话号: string
  时间?: Date
}

function parse(text: string): Receipt | undefined {
  let o: unknown
  try {
    o = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined
  const x = o as Record<string, unknown>
  if (typeof x.大脑 !== 'string' || !BRAINS.has(x.大脑)) return undefined
  if (typeof x.会话号 !== 'string' || !SESSION.test(x.会话号)) return undefined
  const brain = x.大脑 as Receipt['大脑']
  // Codex 会话号进程那条路认出来是小写的：统一成小写，按「大脑+会话号」才去得了重。
  const id = brain === 'codex' ? x.会话号.toLowerCase() : x.会话号
  const ms = typeof x.时间 === 'string' ? Date.parse(x.时间) : NaN
  return { 大脑: brain, 会话号: id, ...(Number.isFinite(ms) ? { 时间: new Date(ms) } : {}) }
}

/** 把这位员工的回执记进会话账（来路「另起命令行」）；记下就删，坏的跳过、坏久了删。全程不抛错。 */
export function ingestReceipts(place: Place, employee: { 员工: string; 名字: string; 员工身份: string }, at: Date): void {
  const dir = receiptsDir(place, employee.员工身份)
  let names: string[]
  try {
    // 回执目录必须是真目录：是链接就整个不读，免得删到别处的文件
    if (!fs.lstatSync(dir).isDirectory()) return
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  const batch: Array<{ file: string; entry: LedgerEntry }> = []
  let handled = 0
  for (const name of names) {
    if (handled >= MAX_PER_ROUND) break
    if (name.startsWith('.') || !name.endsWith('.json')) continue
    const file = path.join(dir, name)
    let got: Receipt | undefined
    try {
      // 只认普通文件：链接、管道、子目录不读也不删
      const st = fs.lstatSync(file)
      if (!st.isFile()) continue
      handled += 1
      got = st.size <= MAX_BYTES ? parse(fs.readFileSync(file, 'utf8')) : undefined
      if (!got) {
        if (at.getTime() - st.mtimeMs > BAD_KEEP_MS) fs.rmSync(file, { force: true })
        continue
      }
    } catch {
      continue
    }
    // 时间离谱（太晚、太早）的按扫库时刻记，别把次数记到不相干的日子
    const t = got.时间?.getTime()
    const when = t !== undefined && t <= at.getTime() + LATE_MS && t >= at.getTime() - OLD_MS ? got.时间! : at
    try {
      const entry = sessionEntry(place, {
        员工: employee.员工,
        员工身份: employee.员工身份,
        名字: employee.名字,
        大脑: got.大脑,
        会话号: got.会话号,
        来路: '另起命令行'
      }, when)
      batch.push({ file, entry })
    } catch {
      // 这份证据写不进，留给下一轮；其余回执照收。
    }
  }
  if (!batch.length) return
  try {
    appendSessionEntries(place, batch.map(({ entry }) => entry))
  } catch {
    // 未确认整批入账前保留回执。已有账行会在下一轮重收时去重。
    return
  }
  for (const { file } of batch) {
    try {
      fs.rmSync(file, { force: true })
    } catch {
      // 删不掉下一轮再收；已入账的行不会重复写
    }
  }
}
