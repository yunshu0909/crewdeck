import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { draftGone, killDraft, signalZCode, startTime, waitGone } from './lifecycle'

// 当前进程仍按员工编号索引。换下来的进程用文件名里不可能出现的 NUL 前缀另存，归属只看完整的员工字段。
type Row = { 员工: string; pid: number; 启动: string; 脑?: string; 日报?: true }
type Table = Record<string, Row>

function gone(row: Row): boolean {
  try {
    process.kill(row.pid, 0)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH'
  }
  const start = startTime(row.pid)
  return !!start && !!row.启动 && start !== row.启动
}

/** 首次通知和超时强关前都核对进程身份。读不到身份时不发信号，也不丢掉记录。 */
function identify(row: Row): 'zcode' | 'brain' | 'daily' | undefined {
  try {
    const cmd = execFileSync('ps', ['-p', String(row.pid), '-o', 'command='], { encoding: 'utf8' })
    if (!row.启动 || startTime(row.pid) !== row.启动) return
    if (row.日报) {
      // 仅认可登记为日报的只读调用。进程组号和启动时间都须与创建时相符。
      const group = execFileSync('ps', ['-p', String(row.pid), '-o', 'pgid='], { encoding: 'utf8' })
      if (Number(group) !== row.pid) return
      if (row.脑 === 'codex' && / exec --json --ephemeral --sandbox read-only /.test(cmd)) return 'daily'
      if (row.脑 === 'claude' && /(?:^|\/)claude --version\s*$/.test(cmd)) return 'daily'
      if (row.脑 === 'claude' && / -p --output-format json .*--safe-mode .*--no-session-persistence/.test(cmd)) return 'daily'
      if (row.脑 === 'agy' && /\sacp\s*$/.test(cmd)) return 'daily'
      if (row.脑 === 'dsh' && / --profile acp --(?:patch |dump-config\s*$)/.test(cmd)) return 'daily'
      return
    }
    if (row.脑 === 'zcode' && /--mode yolo --output-format stream-json/.test(cmd)) return 'zcode'
    if (/app-server|fake-codex|--profile acp|fake-dsh|--permission-prompt-tool stdio|fake-claude|\bagy acp\b|fake-agy\.mjs acp/.test(cmd)) return 'brain'
  } catch {
    // 可能刚刚退出
  }
}

export class BrainPids {
  constructor(private state: string) {}

  private file(): string {
    return path.join(this.state, '大脑进程.json')
  }

  private read(): Table {
    const all: Table = Object.create(null)
    try {
      const rows = JSON.parse(fs.readFileSync(this.file(), 'utf8')) as Table
      for (const [key, row] of Object.entries(rows)) {
        if (!Number.isSafeInteger(row?.pid) || row.pid <= 1 || row.pid === process.pid) continue
        // 旧表没有员工字段，整个键就是编号，不能猜测 # 后面的数字是不是进程号。
        all[key] = { ...row, 员工: row.员工 ?? key }
      }
    } catch {
      // 还没有进程表
    }
    return all
  }

  private write(all: Table): void {
    if (!Object.keys(all).length) return fs.rmSync(this.file(), { force: true })
    fs.mkdirSync(this.state, { recursive: true })
    fs.writeFileSync(this.file(), JSON.stringify(all))
  }

  entries(id: string): Row[] {
    return Object.values(this.read()).filter(row => row.员工 === id)
  }

  record(id: string, brain: string, pid: number, daily = false): void {
    try {
      const all = this.read()
      for (const [key, row] of Object.entries(all)) {
        if (row.员工 !== id) continue
        if (row.pid === pid || gone(row)) delete all[key]
        else if (!daily && key === id) all[`\0${row.pid}`] = row
      }
      all[daily ? `\0${pid}` : id] = { 员工: id, pid, 启动: startTime(pid), 脑: brain, ...(daily && { 日报: true }) }
      this.write(all)
    } catch {
      // 记不下只影响下次清理
    }
  }

  /** 没指定 pid 时只清已退出的当前进程。异步回收还要核对启动时间，不能删掉等待期间的新记录。 */
  forget(id: string, pid?: number | 'all', start?: string): void {
    try {
      const all = this.read()
      let changed = false
      for (const [key, row] of Object.entries(all)) {
        if (row.员工 !== id || (start !== undefined && row.启动 !== start)) continue
        if (pid === 'all' || (pid === undefined ? key === id && gone(row) : row.pid === pid)) {
          delete all[key]
          changed = true
        }
      }
      if (changed) this.write(all)
    } catch {
      // 留给下次清理
    }
  }

  /** 启动和退出共用：并行等所有进程，确认退出才逐条销账。 */
  async killLeftovers(): Promise<void> {
    await Promise.all(Object.values(this.read()).map(async row => {
      const kind = identify(row)
      if (kind) {
        try {
          if (kind === 'daily') killDraft(row.pid)
          else if (kind === 'zcode') signalZCode(row.pid, 'SIGKILL')
          else process.kill(row.pid, 'SIGTERM')
        } catch {
          // 已退出或无权结束，下面再确认
        }
        if (kind === 'daily') await draftGone(row.pid)
        else await waitGone(row.pid, () => identify(row) === kind)
      }
      if (gone(row)) this.forget(row.员工, row.pid, row.启动)
    }))
  }
}
