import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { constants } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import type { Readable } from 'node:stream'
import { snapshot, startTimeOf } from './processes'
import { safePath } from '../employees/writer'
import { finishCommand, type CommandRecord } from './command-record'

export const commandLog = (n: number) => `活/命令/${n}/输出.log`
type Stop = '停掉' | '被打断' | '关分身'

/** 逐流拼整行，避免两个管道交叉时把一把密钥切成两半。超过上限丢到行末。 */
function collect(stream: Readable, line: (s: string) => void, error: () => void) {
  let parts: Buffer[] = []
  let bytes = 0
  let afterCR = false
  const limit = 32 * 1024 * 1024
  function append(part: Buffer) {
    if (!part.length || bytes > limit) return
    bytes += part.length
    if (bytes > limit) parts = []
    else parts.push(part)
  }
  function flush() {
    if (bytes <= limit) line(Buffer.concat(parts, bytes).toString('utf8'))
    parts = []
    bytes = 0
  }
  stream.on('data', (chunk: Buffer) => {
    let start = 0
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]
      const skip = afterCR && c === 10
      afterCR = c === 13
      if (!afterCR && c !== 10) continue
      if (!skip) {
        append(chunk.subarray(start, i))
        flush()
      }
      start = i + 1
    }
    append(chunk.subarray(start))
  })
  stream.once('end', () => { if (bytes) flush() })
  stream.once('error', error)
}

function parseTest(row: CommandRecord, line: string) {
  const start = /^Running (\d+) tests?\b/.exec(line)
  if (start) {
    if (row.记录.at(-1)?.一句.startsWith('已过 ')) row.记录.pop()
    if (row.总数 && !row.没过) row.记录.push({ 时间: new Date().toISOString(), 一句: '单元测试通过，开始窗口测试' })
    row.总数 = Number(start[1])
    row.已过 = row.没过 = 0
    row.失败项 = []
  } else if (/^Tests\s+/.test(line)) {
    const passed = /(\d+) passed/.exec(line)
    const failed = /(\d+) failed/.exec(line)
    if (!passed && !failed) return
    row.已过 = Number(passed?.[1] ?? 0)
    row.没过 = Number(failed?.[1] ?? 0)
    row.总数 = Number(/\((\d+)\)/.exec(line)?.[1] ?? row.已过 + row.没过)
  } else if (line.startsWith('✓') && row.总数) {
    row.已过++
  } else if (/^[✘×]/.test(line)) {
    row.没过++
    if (row.失败项.length < 20) row.失败项.push(line.slice(1).trim().slice(0, 500))
  }
  if (!Number.isSafeInteger(row.总数)) delete row.总数
  if (!Number.isSafeInteger(row.已过)) row.已过 = 0
  if (!Number.isSafeInteger(row.没过)) row.没过 = 0
}

function noteCount(row: CommandRecord) {
  const 一句 = row.总数 ? `已过 ${row.已过} / ${row.总数} 项` : '还在跑（这条命令不报项数）'
  const last = row.记录.at(-1)
  if (last?.一句 === 一句) return
  const latest = { 时间: new Date().toISOString(), 一句 }
  if (last?.一句.startsWith('已过 ')) Object.assign(last, latest)
  else row.记录.push(latest)
}

export interface CommandLaunch {
  dir: string
  env: () => NodeJS.ProcessEnv
  order?: number
  scrub: (text: string) => string
}

export class CommandRun {
  private stopping?: Stop
  private cleanup?: Promise<void>
  readonly done: Promise<void>
  readonly order?: number
  resume?: () => void

  constructor(readonly employee: string, readonly row: CommandRecord,
    private save: (register?: boolean) => boolean, launch?: CommandLaunch) {
    this.order = launch?.order
    if (launch && row.等联网) {
      this.done = new Promise<void>(resolve => {
        this.resume = () => {
          this.resume = undefined
          if (this.stopping) {
            this.finishStopped()
            resolve()
            return
          }
          delete row.等联网
          row.开始 = new Date().toISOString()
          row.记录.push({ 时间: row.开始, 一句: '开跑' })
          resolve(this.execute(launch))
        }
      })
    } else this.done = launch ? this.execute(launch) : this.recover()
  }

  stop(reason: Stop) {
    if (reason === '关分身' || !this.stopping) this.stopping = reason
    this.resume?.()
    this.cleanup ??= this.terminate()
    return this.done
  }

  private async recover() {
    this.stopping = '被打断'
    this.cleanup = this.terminate(true)
    await this.cleanup
    this.finishStopped()
  }

  private finishStopped() {
    finishCommand(this.row, this.stopping === '被打断' ? '被打断' : '停掉')
    if (this.stopping === '关分身') delete this.row.待递话
  }

  /** 组长退出不等于整组退出。重开和升级到 KILL 时都要防止同一个组号已被复用。 */
  private async terminate(recovering = false) {
    const row = this.row
    const group = row.进程组
    if (!group || !row.组长启动) return
    const signal = (sig: NodeJS.Signals | 0) => {
      try { process.kill(-group, sig); return true } catch { return false }
    }
    if (!signal(0)) return
    const owned = (initial: boolean) => {
      const members = snapshot()?.filter(p => p.group === group)
      if (!members) {
        // 整表暂时读不到时只核对已登记的进程，不无限重试阻塞退出。
        const started = startTimeOf(group)
        if (started) return started === row.组长启动
        return !initial || !recovering || row.组员?.some(p => startTimeOf(p.pid) === p.started)
      }
      if (!members.length || members.some(p => p.pid === process.pid)) return false
      const leader = members.find(p => p.pid === group)
      if (leader && leader.started !== row.组长启动) return false
      if (!leader && initial && recovering &&
          !members.some(p => row.组员?.some(a => a.pid === p.pid && a.started === p.started))) return false
      // 发 TERM 后一直跟踪同一组。期间新生的组员也要一起停，不能只看旧名单。
      if (!initial) return true
      // 如果在 5 秒宽限期内再次崩溃，下次靠仍在的同组成员核对归属。
      const rest = members.filter(p => p.pid !== group)
      if (rest.length) {
        row.组员 = rest.map(({ pid, started }) => ({ pid, started }))
        this.save(true)
      }
      return true
    }
    if (!owned(true) || !signal('SIGTERM')) return
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      if (!signal(0)) return
      await delay(40)
    }
    if (!owned(false) || !signal('SIGKILL')) return
    while (signal(0)) await delay(20)
  }

  private async execute({ dir, env, scrub }: CommandLaunch) {
    const row = this.row
    const tail: string[] = []
    let fd: number | undefined
    let timer: NodeJS.Timeout | undefined
    let dirty = false
    let diagnostic = ''
    let logError = false
    let buffer = ''
    const flush = () => {
      if (fd === undefined || !buffer || logError) return
      try { fs.writeFileSync(fd, buffer) } catch { logError = true }
      buffer = ''
    }
    const line = (raw: string, stderr = false) => {
      const clean = scrub(raw)
      if (!logError) {
        buffer += clean + '\n'
        if (buffer.length >= 65536) flush()
      }
      // 给大脑的末尾摘要也要限量，完整行只进日志。先打码再截取，避免切开密钥。
      const text = scrub(stripVTControlCharacters(clean.length > 4096 ? clean.slice(0, 4096) + '…（完整内容见日志）' : clean))
      if (stderr && /^zsh:.*(?:command not found|no such file or directory|permission denied|operation not permitted|exec format error)/i.test(text)) diagnostic = text
      if (text.trim()) row.最后一行 = text.slice(0, 200)
      tail.push(text)
      if (tail.length > 30) tail.shift()
      parseTest(row, text.trim())
      dirty = true
    }
    const failed = (message: string, reason?: string) => {
      row.原因 = reason ?? `开不了命令：${message.slice(0, 40)}`
      row.详情 = message
      finishCommand(row, '没跑起来', tail)
    }
    try {
      const log = safePath(dir, commandLog(row.编号), { makeParents: true })
      fd = fs.openSync(log, 'wx', 0o600)
      if (!fs.statSync(row.目录, { throwIfNoEntry: false })?.isDirectory()) {
        failed(`找不到文件夹 ${row.目录}，命令没有开始。`, '找不到这个文件夹')
        return
      }
      // 组长先等登记成功。此时主进程崩溃会读到 EOF，脚本不会执行。exec 保留组号和启动时间。
      const gate = 'read -r go && [[ "$go" == go ]] && exec /bin/zsh -lc -- "$1" </dev/null'
      const child = spawn('/bin/zsh', ['-fc', gate, 'crewdeck', row.命令], {
        cwd: row.目录, env: env(), detached: true, stdio: ['pipe', 'pipe', 'pipe']
      })
      const closed = new Promise<number>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', (code, signal) => resolve(code ?? (signal ? 128 + constants.signals[signal] : 1)))
      })
      child.stdin.on('error', () => { /* 放行前已经停掉，等 close 收尾。 */ })
      if (child.pid) {
        row.进程组 = child.pid
        row.组长启动 = startTimeOf(child.pid)
        if (!row.组长启动 || !this.save(true)) {
          child.stdin.end()
          await closed
          failed('命令进程没有登记成功，命令没有开始。')
          return
        }
        child.stdin.end('go\n')
      }
      const broken = () => { logError = true }
      collect(child.stdout, line, broken)
      collect(child.stderr, text => line(text, true), broken)
      timer = setInterval(() => {
        flush()
        if (!dirty) return
        dirty = false
        noteCount(row)
        this.save()
      }, 2000)
      const code = await closed
      // 组长正常退出也可能留下关闭了输出管道的后台子进程。
      this.cleanup ??= this.terminate()
      await this.cleanup
      flush()
      if (row.总数) noteCount(row)
      if (this.stopping) {
        this.finishStopped()
      } else if (diagnostic && (code === 126 || code === 127)) {
        row.退出码 = code
        failed(diagnostic, code === 127 ? '找不到这个程序' : undefined)
      } else {
        row.退出码 = code
        finishCommand(row, code === 0 ? '跑完' : '没过', tail)
      }
    } catch (err) {
      const error = err as NodeJS.ErrnoException
      failed(scrub(error.message), error.code === 'ENOTDIR' ? '找不到这个文件夹' : undefined)
    } finally {
      clearInterval(timer)
      flush()
      if (fd !== undefined) {
        try { fs.closeSync(fd) } catch { logError = true }
      }
      if (logError) row.记录.push({ 时间: new Date().toISOString(), 一句: '输出日志没能完整保存' })
    }
  }
}
