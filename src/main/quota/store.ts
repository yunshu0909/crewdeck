import fs from 'node:fs'
import path from 'node:path'

// 额度页记下的 Claude Code 最近一次报的额度放在 Crewdeck 状态目录的「额度」里。
// 只是显示用：先记内存、再写盘；写不下、读出半份都当没有，从不往外抛（这些在员工干活的路上调用，不能挡干活）。
// 启动时由主进程告诉这里目录；没告诉（单元测试里的接头）就只记在内存。

let dir: string | undefined
const memory = new Map<string, unknown>()
const afterDir: Array<() => void> = []

/** 换状态目录时顺手清掉别的模块记在内存里的东西（额度页的「最近一次尝试」要跟着清）。 */
export function afterQuotaDirReset(fn: () => void): void {
  afterDir.push(fn)
}

export function setQuotaDir(d: string | undefined): void {
  dir = d
  memory.clear()
  for (const fn of afterDir) fn()
}

/** 读一份：这次开着时记下过的优先（写盘失败也还在），没有再读盘；读不出当没有。 */
export function readQuotaFile<T>(name: string): T | undefined {
  if (memory.has(name)) return memory.get(name) as T | undefined
  if (!dir) return undefined
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as T
  } catch {
    return undefined
  }
}

/** 记一份（undefined 是清掉）。写盘先写临时文件再换名，写一半不会留下坏文件；写不下不报错。 */
export function writeQuotaFile(name: string, value: unknown): void {
  memory.set(name, value)
  if (!dir) return
  const file = path.join(dir, name)
  try {
    if (value === undefined) {
      fs.rmSync(file, { force: true })
      return
    }
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
    fs.renameSync(tmp, file)
  } catch {
    // 记不下只是页面少一份数
  }
}
