import fs from 'node:fs'
import path from 'node:path'
import type { Attachment } from '../shared/types'
import { isRealImage, sniffImage, type AttachFile } from './brains/attach'
import { safePath } from './employees/writer'

// 你发给员工的附件：发之前先查（条数、文件还在不在、大小），查过才记下你的话；
// 粘贴来的截图没有原文件，存进员工文件夹的「附件/日期/」，拖进来、选进来的不复制、直接交原位置。

export const MAX_FILES = 10
/** 单个文件最大（它在你电脑上，大脑自己去读；这里只是不收离谱的）。 */
export const MAX_FILE_BYTES = 100 * 1024 * 1024
/** 粘贴来的单个、一次粘贴的总共最大（它们要存进员工文件夹）。 */
export const MAX_PASTE_BYTES = 20 * 1024 * 1024
export const MAX_PASTE_TOTAL = 40 * 1024 * 1024

export type Checked = { 来: 'path'; 记: Attachment; 给: AttachFile } | { 来: 'paste'; 名字: string; 数据: string }

/** 发之前能查的都查：不行就报原因（说清哪一个、为什么），什么都不动。
 *  records 是重试时带上的原记录（和 files 一一对应）：粘贴进员工文件夹的截图保留相对路径和「在文件夹里」，
 *  交给大脑的仍是解析后的实际位置。 */
export function checkAttachments(files: unknown, records?: Attachment[]): Checked[] {
  if (files === undefined || files === null) return []
  if (!Array.isArray(files)) throw new Error('附件不对')
  if (files.length > MAX_FILES) throw new Error(`一次最多发 ${MAX_FILES} 个附件`)
  let pasted = 0
  return files.map((raw: unknown, i: number) => {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (typeof o.路径 === 'string') {
      const p = o.路径
      const name = path.basename(p) || p
      if (!path.isAbsolute(p)) throw new Error(`附件「${name}」的位置不对`)
      let st: fs.Stats
      try {
        st = fs.statSync(p)
      } catch {
        throw new Error(`附件「${name}」找不到了（可能被挪走或删掉了），去掉它再发`)
      }
      if (st.isDirectory()) throw new Error(`「${name}」是个文件夹，不能当附件发（把里面的文件发过去，或把位置写在话里）`)
      if (!st.isFile()) throw new Error(`「${name}」不是普通文件，不能当附件发`)
      if (st.size > MAX_FILE_BYTES) throw new Error(`附件「${name}」太大了（最多 ${MAX_FILE_BYTES / 1024 / 1024}MB）`)
      const kept = records?.[i]
      const 种类 = kept?.种类 ?? (isRealImage(p) ? ('图片' as const) : ('文件' as const)) // 照文件内容认，不看名字
      const 记 = kept ? { ...kept, 大小: st.size } : { 名字: name, 路径: p, 种类, 大小: st.size }
      return { 来: 'path' as const, 记, 给: { 名字: kept?.名字 ?? name, 路径: p, 种类, 大小: st.size } }
    }
    if (typeof o.名字 === 'string' && typeof o.数据 === 'string') {
      const pad = o.数据.endsWith('==') ? 2 : o.数据.endsWith('=') ? 1 : 0
      const bytes = Math.floor((o.数据.length * 3) / 4) - pad
      if (bytes > MAX_PASTE_BYTES) throw new Error(`粘贴的内容太大了（最多 ${MAX_PASTE_BYTES / 1024 / 1024}MB）`)
      pasted += bytes
      if (pasted > MAX_PASTE_TOTAL) throw new Error(`一次粘贴的内容太多了（总共最多 ${MAX_PASTE_TOTAL / 1024 / 1024}MB）`)
      if (!o.数据) throw new Error('粘贴的内容是空的')
      return { 来: 'paste' as const, 名字: o.名字, 数据: o.数据 }
    }
    throw new Error('附件不对')
  })
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 粘贴来的存进员工文件夹的「附件/日期/」（名字由 Crewdeck 起，不用页面给的名字当路径；已有的不覆盖）；返回记下的、交给大脑的、这次新存的文件（后面失败了清掉用）。 */
export function storeAttachments(dir: string, checked: Checked[], now: Date = new Date()): { 记: Attachment[]; 给: AttachFile[]; 新存: string[] } {
  const 记: Attachment[] = []
  const 给: AttachFile[] = []
  const 新存: string[] = []
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  let n = 0
  try {
    for (const c of checked) {
      if (c.来 === 'path') {
        记.push(c.记)
        给.push(c.给)
        continue
      }
      const buf = Buffer.from(c.数据, 'base64')
      if (!buf.length) throw new Error('粘贴的内容是空的')
      // 扩展名照真格式定（图片按文件头认）；认不出的才用页面给的扩展名（只收字母数字），再不行就 .bin
      const given = path.extname(c.名字).toLowerCase()
      const ext = sniffImage(buf)?.ext ?? (/^\.[a-z0-9]{1,8}$/.test(given) ? given : '.bin')
      let file = ''
      let rel = ''
      for (;;) {
        rel = `附件/${day}/粘贴-${stamp}-${++n}${ext}`
        file = safePath(dir, rel, { makeParents: true })
        let fd: number
        try {
          fd = fs.openSync(file, 'wx') // 独占创建：已有的不覆盖
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
          continue
        }
        新存.push(file) // 建出来就登记：写到一半失败也清得掉
        try {
          // 一次可能只写进去一部分（磁盘快满时）：写满为止，写不动就报错
          for (let off = 0; off < buf.length; ) {
            const n = fs.writeSync(fd, buf, off, buf.length - off)
            if (n <= 0) throw new Error('截图没存完整（磁盘可能满了）')
            off += n
          }
        } finally {
          fs.closeSync(fd)
        }
        break
      }
      const name = path.basename(rel)
      const 种类 = sniffImage(buf) ? ('图片' as const) : ('文件' as const)
      记.push({ 名字: name, 路径: rel, 种类, 大小: buf.length, 在文件夹里: true })
      给.push({ 名字: name, 路径: file, 种类, 大小: buf.length })
    }
  } catch (err) {
    removeStored(新存) // 存到一半失败：这次存下的不留
    throw err
  }
  return { 记, 给, 新存 }
}

/** 清掉这次新存的粘贴文件（发送没成时用）。 */
export function removeStored(files: string[]): void {
  for (const f of files) {
    try {
      fs.rmSync(f, { force: true })
    } catch {
      // 这个清不掉，接着清别的
    }
  }
}

/** 记下的附件现在在哪（粘贴的在员工文件夹里）。 */
export function attachmentPath(dir: string, a: Attachment): string {
  return a.在文件夹里 ? safePath(dir, a.路径) : a.路径
}
