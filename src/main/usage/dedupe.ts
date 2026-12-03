import fs from 'node:fs'
import path from 'node:path'
import type { FileState } from './types'

export interface ReadLinesResult {
  lines: string[]
  state?: FileState
  missing: boolean
  reset: boolean
  error?: string
}

/** 增量读一个文件：只读上次读到之后的新字节；变短、换了文件、改回旧时间就从头读。 */
export function readNewLines(file: string, prev: FileState | undefined): ReadLinesResult {
  let stat: fs.Stats
  try {
    stat = fs.statSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { lines: [], missing: true, reset: false }
    }
    return { lines: [], missing: false, reset: false, error: `读不到 ${file}：${(error as Error).message}` }
  }
  if (!stat.isFile()) return { lines: [], missing: true, reset: false }

  const sameFile = !!prev && prev.设备 === stat.dev && prev.节点 === stat.ino
  const shrunk = !!prev && (stat.size < prev.读到 || stat.mtimeMs < prev.修改)
  const reset = !prev || !sameFile || shrunk
  const offset = reset ? 0 : prev!.读到

  if (!reset && stat.size === prev!.读到 && stat.mtimeMs === prev!.修改) {
    return { lines: [], missing: false, reset: false, state: prev }
  }
  // 大小没变但修改时间变了：可能是原地换了一份，按从头读处理（各解析器都幂等）。
  if (!reset && stat.size === prev!.读到 && stat.mtimeMs !== prev!.修改) {
    return readNewLines(file, { ...prev!, 设备: -1, 节点: -1, 读到: 0, 剩余: '' })
  }

  let chunk: Buffer
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const len = Math.max(0, stat.size - offset)
      chunk = Buffer.alloc(len)
      let got = 0
      while (got < len) {
        const n = fs.readSync(fd, chunk, got, len - got, offset + got)
        if (n <= 0) break
        got += n
      }
      if (got < len) chunk = chunk.subarray(0, got)
    } finally {
      fs.closeSync(fd)
    }
  } catch (error) {
    return { lines: [], missing: false, reset, error: `读不到 ${file}：${(error as Error).message}` }
  }

  // 读到位置就停在没换行的残行开头：下一轮从同一位置重读，所以不另存一份残行内容，免得拼两遍。
  const combined = chunk
  const lastNewline = combined.lastIndexOf(0x0a)
  const completeEnd = lastNewline >= 0 ? lastNewline + 1 : 0
  const complete = combined.subarray(0, completeEnd)
  const leftover = combined.subarray(completeEnd)
  const lines = complete.toString('utf8').split('\n').filter((line) => line.trim())
  // 末尾还没换行的一条也先试一次：解析器自己幂等，下一轮重读也不会重复计。
  if (leftover.length) {
    const tail = leftover.toString('utf8')
    if (tail.trim()) lines.push(tail)
  }

  return {
    lines,
    missing: false,
    reset,
    state: {
      大小: stat.size,
      修改: stat.mtimeMs,
      设备: stat.dev,
      节点: stat.ino,
      读到: offset + completeEnd,
      剩余: '',
      会话号: prev?.会话号
    }
  }
}

/**
 * 按块读一份按行记的账，逐行交给 fn；不把整份文本拿在手里（进程账只增不减）。
 * 切法和整份读再 split('\n') 一样：按换行字节切（不会落在多字节字符中间），末行没换行也交出。读不了就抛错。
 * 给了 limit 就只看前 limit 个字节，像在那一刻整份读了一次。
 */
export function forEachLine(file: string, fn: (line: string) => void, chunkBytes = 1024 * 1024, limit = Infinity): void {
  const fd = fs.openSync(file, 'r')
  try {
    // 读块反复用同一块；只有跨块的那半行另拷一份，不每块新拼一份大缓冲（几百块下来会攒出上百 MB 待回收）。
    const chunk = Buffer.alloc(chunkBytes)
    let carry: Buffer | undefined
    let total = 0
    for (;;) {
      // 只读到 limit 为止：同一份账读两遍时，两遍看到的是同样的字节，读着时追加的新行留给下一轮。
      const want = Math.min(chunk.length, limit - total)
      if (want <= 0) break
      const n = fs.readSync(fd, chunk, 0, want, null)
      if (n <= 0) break
      total += n
      const view = chunk.subarray(0, n)
      let start = 0
      if (carry) {
        const nl = view.indexOf(0x0a)
        if (nl < 0) {
          carry = Buffer.concat([carry, view])
          continue
        }
        fn(Buffer.concat([carry, view.subarray(0, nl)]).toString('utf8'))
        carry = undefined
        start = nl + 1
      }
      for (let nl = view.indexOf(0x0a, start); nl >= 0; nl = view.indexOf(0x0a, start)) {
        fn(view.toString('utf8', start, nl))
        start = nl + 1
      }
      if (start < n) carry = Buffer.from(view.subarray(start))
    }
    fn(carry ? carry.toString('utf8') : '')
  } finally {
    fs.closeSync(fd)
  }
}

export interface WalkResult {
  files: string[]
  errors: string[]
}

/** 递归找普通文件；不跟链接（免得绕圈）。读不了的目录记一条错，不让整天算完整。 */
export function walkFiles(root: string, match: (name: string) => boolean, maxDepth = 12): WalkResult {
  const files: string[] = []
  const errors: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(`读不到 ${dir}：${(error as Error).message}`)
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full, depth + 1)
      else if (entry.isFile() && match(entry.name)) files.push(full)
    }
  }
  walk(root, 0)
  return { files, errors }
}

export function listDirs(root: string): fs.Dirent[] {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((x) => x.isDirectory())
  } catch {
    return []
  }
}

export function safeRealpath(p: string): string {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return path.resolve(p)
  }
}

export function readFirstLine(file: string): string | undefined {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.alloc(64 * 1024)
      const n = fs.readSync(fd, buf, 0, buf.length, 0)
      if (n <= 0) return undefined
      const text = buf.subarray(0, n).toString('utf8')
      const at = text.indexOf('\n')
      return at >= 0 ? text.slice(0, at) : text
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return undefined
  }
}

export function readJsonLine(line: string): Record<string, unknown> | undefined {
  try {
    const o = JSON.parse(line) as unknown
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export function statSafe(file: string): fs.Stats | undefined {
  try {
    return fs.statSync(file)
  } catch {
    return undefined
  }
}