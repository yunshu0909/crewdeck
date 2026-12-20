import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { BrainId } from '../../shared/types'
import { brainEnv, locateProgram } from './locate'

type Cli = { program: string; stamp: string }

function fileStamp(file: string): string {
  const real = fs.realpathSync(file)
  return `${real}:${fs.statSync(real).mtimeMs}`
}

export function versionOf(output: string): string | undefined {
  return /\b\d+\.\d+\.\d+(?:[-+][\w.+-]+)?/.exec(output)?.[0]
}

/** 程序的完整指纹（真实路径 + 修改时间）；读不到就抛错。换版检查和 #118 的登录记忆共用这一份。 */
export function programStamp(id: BrainId, program: string): string {
  let stamp = fileStamp(program)
  if (id === 'codex') {
    // ChatGPT.app 的 Codex 入口是脚本，应用升级可能只换应用包内的可执行文件。
    const target = path.resolve(path.dirname(fs.realpathSync(program)), '../CodexCLI.app/Contents/MacOS/codex')
    if (fs.existsSync(target)) stamp += `\n${fileStamp(target)}`
  }
  return stamp
}

/** 每家 CLI 共用一次探测，员工各自比较自己已启动的版本。 */
export class BrainRefresh {
  private known = new Map<BrainId, { stamp: string; version: string }>()
  private running = new Map<BrainId, Promise<void>>()

  private cli(id: BrainId): Cli | undefined {
    try {
      const program = locateProgram(id)
      if (!program) return undefined
      return { program, stamp: programStamp(id, program) }
    } catch {
      return undefined
    }
  }

  stamp(id: BrainId): string | undefined {
    return this.cli(id)?.stamp
  }

  opened(id: BrainId, stamp: string | undefined, output: string): string | undefined {
    const version = versionOf(output)
    if (version && stamp && stamp === this.stamp(id)) {
      this.known.set(id, { stamp, version })
      return version
    }
    const known = this.known.get(id)
    return known?.stamp === stamp ? known?.version : undefined
  }

  async available(id: BrainId): Promise<string | undefined> {
    await this.running.get(id)
    const known = this.known.get(id)
    return known?.stamp === this.stamp(id) ? known?.version : undefined
  }

  check(id: BrainId): void {
    if (this.running.has(id)) return
    const cli = this.cli(id)
    if (!cli || this.known.get(id)?.stamp === cli.stamp) return
    const probe = new Promise<void>((resolve) => {
      execFile(cli.program, ['--version'], { env: brainEnv(process.env, id), timeout: 10000, maxBuffer: 16384 }, (error, output) => {
        if (!error) this.opened(id, cli.stamp, output)
        resolve()
      })
    })
    this.running.set(id, probe)
    void probe.then(() => this.running.delete(id))
  }
}
