import fs from 'node:fs'
import type { Place } from '../paths'
import { atomicWrite, selfCheckFile } from './day'

export const PROCESS_WARN_MS = 50
/**
 * 扫库子进程的峰值上限。真机实测：空 Electron utilityProcess 约 64 MB；读用量状态和
 * Claude/Codex 日档后约 95 MB；DSH 日志逐帧解压再收一次垃圾后约 127～129 MB。
 * 100 MB 对这条链路本来就紧，放到 160 MB 留一点余量，超过才记警告。
 */
export const SCAN_WARN_BYTES = 160 * 1024 * 1024

export interface SelfCheck {
  版本: 1
  更新时间: string
  看进程: {
    最近毫秒: number
    累计次数: number
    超时次数: number
  }
  扫库: {
    最近毫秒: number
    最近峰值字节: number
    累计次数: number
    超峰值次数: number
  }
  警告: Array<{ 时间: string; 事: string }>
}

export function loadSelfCheck(place: Place): SelfCheck {
  try {
    const o = JSON.parse(fs.readFileSync(selfCheckFile(place), 'utf8')) as SelfCheck
    if (o?.版本 === 1) return o
  } catch {
    // 没有或坏了：从空的自检开始
  }
  return {
    版本: 1,
    更新时间: new Date(0).toISOString(),
    看进程: { 最近毫秒: 0, 累计次数: 0, 超时次数: 0 },
    扫库: { 最近毫秒: 0, 最近峰值字节: 0, 累计次数: 0, 超峰值次数: 0 },
    警告: []
  }
}

function save(place: Place, self: SelfCheck, at: Date): void {
  self.更新时间 = at.toISOString()
  atomicWrite(selfCheckFile(place), JSON.stringify(self))
}

function warn(self: SelfCheck, at: Date, 事: string): void {
  self.警告.push({ 时间: at.toISOString(), 事 })
  if (self.警告.length > 30) self.警告.splice(0, self.警告.length - 30)
}

export function recordProcessCheck(place: Place, 毫秒: number, at: Date = new Date()): SelfCheck {
  const self = loadSelfCheck(place)
  self.看进程.最近毫秒 = Math.max(0, Math.round(毫秒))
  self.看进程.累计次数 += 1
  if (毫秒 > PROCESS_WARN_MS) {
    self.看进程.超时次数 += 1
    warn(self, at, `看进程占了主进程 ${Math.round(毫秒)} 毫秒（超过 ${PROCESS_WARN_MS} 毫秒）`)
  }
  save(place, self, at)
  return self
}

export function recordScan(place: Place, 毫秒: number, 峰值字节: number, at: Date = new Date()): SelfCheck {
  const self = loadSelfCheck(place)
  self.扫库.最近毫秒 = Math.max(0, Math.round(毫秒))
  self.扫库.最近峰值字节 = Math.max(0, Math.floor(峰值字节))
  self.扫库.累计次数 += 1
  if (峰值字节 > SCAN_WARN_BYTES) {
    self.扫库.超峰值次数 += 1
    warn(self, at, `扫库峰值 ${Math.round(峰值字节 / 1024 / 1024)} MB（超过 ${Math.round(SCAN_WARN_BYTES / 1024 / 1024)} MB）`)
  }
  save(place, self, at)
  return self
}
/** 子进程超时/崩溃/没给摘要：也留一条，别让自检看起来什么都没发生。 */
export function recordScanFailure(place: Place, reason: string, at: Date = new Date()): SelfCheck {
  const self = loadSelfCheck(place)
  self.扫库.累计次数 += 1
  warn(self, at, `扫库没成功：${reason}`)
  save(place, self, at)
  return self
}
