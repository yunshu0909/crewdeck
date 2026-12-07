import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CLAUDE_FALLBACK } from './claude-models'

// Claude Code 四个简称（fable / opus / sonnet / haiku）各对应哪个实际版本（#47）。
// 从本机 Claude Code 自己存的会话记录里认：只看 assistant 那一行的 model 字段，不读对话内容、不碰钥匙；
// 每个简称取最近见过的那个，记进 Crewdeck 状态目录的一份小文件，重启后不用等员工发话就有。
// 员工开工时 Claude Code 自己报的实际版本以它为准、改记录。规则只有一条，不比时间：
// 读记录读出的和上次读出的不一样（记录里出现了新东西）就听记录，一样就留着员工后来报的。

export const VERSIONS_FILE = 'Claude模型版本.json'

export type ScanResult = Record<string, { 全名: string }>

/** 读记录的上限：只看最近改过的这些文件，每个只读尾部这么多。 */
const LIMITS = { maxFiles: 300, maxEntries: 20000, tailBytes: 256 * 1024, maxDepth: 4 }

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const raw = env.CLAUDE_CONFIG_DIR?.trim()
  return raw ? path.resolve(raw) : path.join(home, '.claude')
}

/** 实际版本属于哪个简称：只认 claude- 开头、正好含一个已知简称的；都不含时认「claude-系列-数字」里的系列（新出的系列）；只报了简称本身的不算。 */
export function shortOf(model: string, shorts: readonly string[] = CLAUDE_FALLBACK.模型): string | undefined {
  const m = model.trim().toLowerCase()
  if (!m.startsWith('claude-') || m.length > 100) return undefined
  const hits = shorts.filter((s) => new RegExp(`(^|[-_.])${s}([-_.\\[]|$)`).test(m))
  if (hits.length) return hits.length === 1 ? hits[0] : undefined
  return /^claude-([a-z]{2,20})-\d/.exec(m)?.[1]
}

/** 一行记录里 assistant 自己的 model（别的行、工具参数里的、合成的都不认）。 */
function modelOfLine(line: string): string | undefined {
  if (!line.includes('"model"') || !line.includes('"assistant"')) return undefined
  try {
    const o = JSON.parse(line) as { type?: unknown; message?: { model?: unknown } } | null
    const model = o && o.type === 'assistant' ? o.message?.model : undefined
    return typeof model === 'string' ? model : undefined
  } catch {
    return undefined
  }
}

async function listLogs(projects: string, maxDepth: number, maxEntries: number): Promise<Array<{ file: string; mtime: number }>> {
  const out: Array<{ file: string; mtime: number }> = []
  let entries = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    let list: fs.Dirent[]
    try {
      list = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of list) {
      if (++entries > maxEntries) return
      const p = path.join(dir, d.name)
      if (d.isDirectory()) {
        if (depth < maxDepth) await walk(p, depth + 1)
      } else if (d.isFile() && d.name.toLowerCase().endsWith('.jsonl')) {
        try {
          out.push({ file: p, mtime: (await fs.promises.stat(p)).mtimeMs })
        } catch {
          // 刚被删：跳过
        }
      }
    }
  }
  await walk(projects, 1)
  return out
}

/** 读文件尾部，按行从后往前给（从中间开始读的，第一截半行扔掉）。 */
async function tailLines(file: string, tailBytes: number): Promise<string[]> {
  const fh = await fs.promises.open(file, 'r')
  try {
    const size = (await fh.stat()).size
    const start = Math.max(0, size - tailBytes)
    const buf = Buffer.alloc(size - start)
    const { bytesRead } = await fh.read(buf, 0, buf.length, start)
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n')
    if (start > 0) lines.shift()
    return lines.reverse()
  } finally {
    await fh.close()
  }
}

/** 在 Claude Code 记录目录里认出每个简称最近见过的版本。读不到的当没见过，从不报错。 */
export async function scanClaudeModels(
  root: string,
  opts: { tailBytes?: number; maxFiles?: number; shorts?: readonly string[] } = {}
): Promise<ScanResult> {
  const shorts = opts.shorts ?? CLAUDE_FALLBACK.模型
  const found: ScanResult = {}
  try {
    const files = (await listLogs(path.join(root, 'projects'), LIMITS.maxDepth, LIMITS.maxEntries))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, opts.maxFiles ?? LIMITS.maxFiles)
    // 新文件在前、文件里靠后的行在前：每个简称第一次见到的就是最近的
    for (const { file } of files) {
      let lines: string[]
      try {
        lines = await tailLines(file, opts.tailBytes ?? LIMITS.tailBytes)
      } catch {
        continue
      }
      for (const line of lines) {
        const model = modelOfLine(line)
        const short = model ? shortOf(model, shorts) : undefined
        if (model && short && !found[short]) found[short] = { 全名: model }
      }
      if (shorts.every((s) => found[s])) break
    }
  } catch {
    // 读不到就当没见过
  }
  return found
}

/** Crewdeck 记着的「简称→版本」：员工报的直接记；读记录读出了和上次不一样的才改。 */
export class ModelVersions {
  /** 现在显示的版本。 */
  private versions: Record<string, string> = {}
  /** 上次读记录读出的：这次读出的一样，说明记录里没有新东西，不盖员工后来报的。 */
  private lastScan: Record<string, string> = {}
  private file: string

  constructor(
    stateDir: string,
    private onChange?: (versions: Record<string, string>) => void
  ) {
    this.file = path.join(stateDir, VERSIONS_FILE)
    try {
      const o = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { 版本?: unknown; 上次读到?: unknown }
      this.versions = cleanMap(o?.版本)
      this.lastScan = cleanMap(o?.上次读到)
    } catch {
      // 没有、或坏了：当没见过
    }
  }

  get(): Record<string, string> {
    return { ...this.versions }
  }

  /** 员工开工时 Claude Code 报的实际版本。 */
  report(model: string): void {
    const short = shortOf(model)
    if (!short || this.versions[short] === model) return
    this.versions[short] = model
    this.save(true)
  }

  /** 后台读一遍本机记录：每个简称读出的和上次读出的不一样才改成它。 */
  async refresh(root: string = claudeConfigDir()): Promise<void> {
    const found = await scanClaudeModels(root)
    let shown = false
    let seen = false
    for (const [short, v] of Object.entries(found)) {
      if (this.lastScan[short] === v.全名) continue
      this.lastScan[short] = v.全名
      seen = true
      if (this.versions[short] !== v.全名) {
        this.versions[short] = v.全名
        shown = true
      }
    }
    if (seen) this.save(shown)
  }

  private save(notify: boolean): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ 格式: 1, 版本: this.versions, 上次读到: this.lastScan }, null, 2) + '\n')
      fs.renameSync(tmp, this.file)
    } catch (err) {
      console.error(`[crewdeck] 模型版本记录没写上：${(err as Error).message}`)
    }
    if (notify) this.onChange?.(this.get())
  }
}

/** 文件里读回的一张「简称→全名」：只留认得出、和简称对得上的。 */
function cleanMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [short, full] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof full === 'string' && shortOf(full) === short) out[short] = full
  }
  return out
}
