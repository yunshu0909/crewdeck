import fs from 'node:fs'
import path from 'node:path'
import type { NotifySettings } from '../shared/types'

// Crewdeck 自己的设置（设计规范 7.5、10 节）：什么时候叫你。存在 Crewdeck 状态目录的「设置.json」，不写员工文件夹。
// 读不出、坏了当默认（全开）；只认这四个开关。

const FILE = '设置.json'
export const DEFAULT_NOTIFY: NotifySettings = { 问了你: true, 做完了: true, 出错: true, 程序坞: true }
const KEYS = Object.keys(DEFAULT_NOTIFY) as Array<keyof NotifySettings>

function clean(v: unknown, base: NotifySettings): NotifySettings {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  return Object.fromEntries(KEYS.map((k) => [k, typeof o[k] === 'boolean' ? o[k] : base[k]])) as unknown as NotifySettings
}

export function readNotify(state: string): NotifySettings {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(state, FILE), 'utf8')) as { 通知?: unknown }
    return clean(o?.通知, DEFAULT_NOTIFY)
  } catch {
    return { ...DEFAULT_NOTIFY }
  }
}

/** 存通知开关（只认四个开关，别的不收）；先写临时文件再改名。返回存下的那份。 */
export function writeNotify(state: string, v: unknown): NotifySettings {
  const next = clean(v, readNotify(state))
  let all: Record<string, unknown> = {}
  try {
    const o = JSON.parse(fs.readFileSync(path.join(state, FILE), 'utf8')) as unknown
    if (o && typeof o === 'object' && !Array.isArray(o)) all = o as Record<string, unknown>
  } catch {
    all = {}
  }
  fs.mkdirSync(state, { recursive: true })
  const target = path.join(state, FILE)
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({ ...all, 通知: next }, null, 2))
  fs.renameSync(tmp, target)
  return next
}
