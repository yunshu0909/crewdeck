import fs from 'node:fs'
import path from 'node:path'

// 你发给员工的图片和文件，三家大脑共用的几件小事：认哪些是图、把位置写进那句话、读出能直接给大脑看的图。
// 大脑能直接看图的把图交给它；看不了的、不是图的文件，把位置写进这句话。

export interface AttachFile {
  名字: string
  /** 绝对路径（大脑在这台电脑上读得到的位置）。 */
  路径: string
  种类: '图片' | '文件'
  大小?: number
}

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

/** 直接交给大脑看的图，单张最多这么大；更大的只写位置。 */
// （编码成 base64 会大三分之一，Claude 一张图编码后最多 5MB，所以原图留到 3.5MB）
export const INLINE_LIMIT = Math.floor(3.5 * 1024 * 1024)

export function imageMime(name: string): string | undefined {
  return IMAGE_MIME[path.extname(name).toLowerCase()]
}

/** 照文件开头的几个字节认图片格式（不信扩展名：名字写 png 里面是 jpeg 的，交给大脑时按真格式报）。 */
export function sniffImage(head: Buffer): { mime: string; ext: string } | undefined {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png' }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' }
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.subarray(0, 6).toString('latin1'))) return { mime: 'image/gif', ext: '.gif' }
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: '.webp' }
  return undefined
}

/** 这个文件开头几个字节是不是图片（不看名字）。 */
export function isRealImage(file: string): boolean {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const b = Buffer.alloc(16)
      const n = fs.readSync(fd, b, 0, 16, 0)
      return !!sniffImage(b.subarray(0, n))
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

export function kindOf(name: string): '图片' | '文件' {
  return imageMime(name) ? '图片' : '文件'
}

/** 那句话：你打的字，后面接上所有附件的位置；只发附件时整句就是位置那一段。 */
export function composeText(text: string, files?: AttachFile[]): string {
  if (!files?.length) return text
  const note = [
    '老板附了这些文件（在这台电脑上的位置）：',
    ...files.map((f) => `- ${f.名字}（${f.种类}）：${f.路径}`)
  ].join('\n')
  return text.trim() ? `${text}\n\n${note}` : note
}

/** 能直接交给大脑看的图（认得出格式、不超过上限、读得到）；读不到的跳过，位置照样在那句话里。 */
export function inlineImages(files?: AttachFile[]): Array<{ 名字: string; mime: string; data: string }> {
  const out: Array<{ 名字: string; mime: string; data: string }> = []
  for (const f of files ?? []) {
    if (f.种类 !== '图片') continue
    try {
      if (fs.statSync(f.路径).size > INLINE_LIMIT) continue
      const bytes = fs.readFileSync(f.路径)
      const mime = sniffImage(bytes)?.mime // 照真格式报；认不出（名字写图片、里面不是）就只写位置
      if (!mime) continue
      out.push({ 名字: f.名字, mime, data: bytes.toString('base64') })
    } catch {
      // 读不到：只写位置
    }
  }
  return out
}
