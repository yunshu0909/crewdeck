import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { format } from 'node:util'
import { redact } from './conversation/redact'

const limit = 5 * 1024 * 1024
let directory: string | undefined

// 只在主入口完成隔离检查后安装。测试及开发副本没有真实日志目录的回退路径。
export function installMainLog(state: string, packaged: boolean, test: boolean) {
  directory = packaged && !test ? path.join(os.homedir(), 'Library/Logs/Crewdeck') : path.join(state, 'Logs')
  process.on('uncaughtExceptionMonitor', error => writeMainLog('error', format(error)))
  process.on('warning', warning => writeMainLog('warn', format(warning)))
  for (const method of ['error', 'warn', 'log'] as const) {
    const report = console[method].bind(console)
    console[method] = (...args) => {
      const text = redact(format(...args))
      if (method !== 'log') writeMainLog(method, text)
      report(text)
    }
  }
}

export function writeMainLog(level: 'info' | 'warn' | 'error', text: string, dir = directory) {
  if (!dir) return
  try {
    const file = path.join(dir, 'crewdeck.log')
    const clean = redact(text).replace(/[\r\n]+/g, ' ')
    const line = new Date().toISOString() + ' [' + level + '] ' + clean.slice(0, 65536) + '\n'
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!fs.lstatSync(dir).isDirectory()) return
    const st = fs.lstatSync(file, { throwIfNoEntry: false })
    if (st && (!st.isFile() || st.nlink !== 1)) return
    if (st && st.size + Buffer.byteLength(line) > limit) {
      // 当前文件和前两份共三份。rename 原子替换最早的一份。
      if (fs.existsSync(file + '.1')) fs.renameSync(file + '.1', file + '.2')
      fs.renameSync(file, file + '.1')
    }
    fs.appendFileSync(file, line, { mode: 0o600 })
  } catch { /* 磁盘满、权限故障不能打断原工作，也不能递归报告。 */ }
}
