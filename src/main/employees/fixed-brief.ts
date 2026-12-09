import fs from 'node:fs'
import path from 'node:path'

export const FIXED_BRIEF_FILE = '派活固定交代.md'

// Claude 通过命令行参数接收说明，限制可选正文的大小，给原有说明和参数留出空间。
const BYTE_LIMIT = 16 * 1024

/** 读取员工自己的固定交代。文件没写或为空白时返回 undefined，无效文件拒绝派活。 */
export function readFixedBrief(dir: string): string | undefined {
  try {
    const file = path.join(dir, FIXED_BRIEF_FILE)
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > BYTE_LIMIT) throw new Error()
      // 读取时文件可能还在变长。多读一个字节以区分刚好够和超过限制。
      const bytes = Buffer.alloc(BYTE_LIMIT + 1)
      let size = 0
      while (size < bytes.length) {
        const count = fs.readSync(fd, bytes, size, bytes.length - size, null)
        if (count === 0) break
        size += count
      }
      if (size > BYTE_LIMIT) throw new Error()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
      if (text.includes('\u0000')) throw new Error()
      return text.trim() ? text.trimEnd() : undefined
    } finally {
      fs.closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new FixedBriefError()
  }
}

export class FixedBriefError extends Error {
  constructor() {
    super(`「${FIXED_BRIEF_FILE}」读不出：请换成能打开的 UTF-8 文本文件（不用链接，最多 16 KB）`)
  }
}
