import fs from 'node:fs'
import type { Attachment, LogEntry } from '../shared/types'
import { imageMime, isRealImage } from './brains/attach'
import { attachmentPath } from './attachments'

/**
 * 从对话记录里认出「你」那条的第几个附件对应的图片原文件。缩略图和点开看原图共用这一份判断：
 * 不是图片、路径里有被打码的片段（只说文件名，不当成原文件丢了）给 undefined；
 * 记着是图片但文件已经不在、不再是普通文件、或者路径后来被换成了非图片文件，给「没了」。
 */
export function imageTarget(
  entries: LogEntry[],
  dir: string,
  seq: number,
  第几个: number
): { file: string } | { 没了: true } | undefined {
  const a: Attachment | undefined = entries.find((e) => e.序号 === seq && e.类 === '你')?.附件?.[第几个]
  if (!a || a.种类 !== '图片') return undefined
  if (a.路径.includes('［已打码］')) return undefined // 路径里有被打码的片段：找不到原文件，只显示文件名（不说原文件丢了）
  try {
    const file = attachmentPath(dir, a)
    if (!fs.statSync(file).isFile()) return { 没了: true }
    // 路径后来被换成别的文件（导出失败留下空文件、同名覆盖）：不再当这张图，页面照「原文件已找不到」处理
    if (!isRealImage(file)) return { 没了: true }
    return { file }
  } catch {
    return { 没了: true } // 原文件已经不在了
  }
}

/**
 * 员工话里直接写出的本机图片链接：扩展名在认图名单里、文件内容也确实像图片。
 * 这种点了用系统默认程序打开看图；名单外的格式和普通文件照旧在访达里定位。
 */
export function isLinkedImage(file: string): boolean {
  return imageMime(file) !== undefined && isRealImage(file)
}
