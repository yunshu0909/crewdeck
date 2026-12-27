import fs from 'node:fs'
import path from 'node:path'
import { appendEntry } from './log'
import { hide, redactDeep, type Secrets } from './redact'

// 你的回答已经送给大脑、只是对话记录没写进去：存一份到状态目录，下次启动补记。

type Row = { 卡?: unknown; 状态?: unknown; 回答?: unknown }

const read = (file: string): Row[] => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Row[]
  } catch {
    return []
  }
}

export function keepUnlogged(file: string, 卡: string, 状态: string, 回答: Record<string, string> | undefined, secrets: Secrets): void {
  try {
    // 选了什么也存下：和正常写入一样先打码、去掉你答过的保密值
    const safe = 回答 ? (redactDeep(hide(回答, secrets)) as Record<string, string>) : undefined
    const all = [...read(file), { 卡, 状态, ...(safe ? { 回答: safe } : {}) }]
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(all))
  } catch {
    // 状态目录也写不进去：至少这次打开期间窗口显示对
  }
}

/** 补记（标「补记」），返回答过的卡。还写不进去的交给 still 照实显示，文件留着下次再补。 */
export function restoreUnlogged(file: string, dir: string, still: (卡: string, 状态: string) => void): Set<string> {
  const left = read(file)
  if (!left.length) return new Set()
  try {
    for (const x of left)
      if (typeof x.卡 === 'string' && typeof x.状态 === 'string')
        appendEntry(dir, '确认', { 卡: x.卡, 状态: x.状态, ...(x.回答 && typeof x.回答 === 'object' ? { 回答: x.回答 } : {}), 补记: true })
    fs.rmSync(file, { force: true })
  } catch {
    for (const x of left) if (typeof x.卡 === 'string' && typeof x.状态 === 'string') still(x.卡, x.状态)
  }
  return new Set(left.flatMap((x) => typeof x.卡 === 'string' ? [x.卡] : []))
}
