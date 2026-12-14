import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { employeeIdentity } from '../brains/current'

export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const enabled = () => process.env.CREWDECK_CONTINUITY !== '0'

export interface Project {
  key: string
  root: string
}

function pointer(file: string): string {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.size > 4096 || stat.nlink !== 1) throw new Error('项目指针不明')
  return fs.readFileSync(file, 'utf8').trim()
}

// 不执行仓库里的程序。工作副本必须有从公共仓库指回本副本的登记。
function repository(root: string): string | undefined {
  const dot = path.join(root, '.git')
  if (!fs.existsSync(dot)) return
  let common = dot
  if (!fs.lstatSync(dot).isDirectory()) {
    const match = /^gitdir: (.+)$/.exec(pointer(dot))
    if (!match) throw new Error('项目不明')
    const admin = fs.realpathSync(path.resolve(root, match[1]!))
    common = fs.realpathSync(path.resolve(admin, pointer(path.join(admin, 'commondir'))))
    if (path.dirname(admin) !== path.join(common, 'worktrees') ||
        fs.realpathSync(path.resolve(admin, pointer(path.join(admin, 'gitdir')))) !== dot) throw new Error('副本不明')
  }
  if (!fs.lstatSync(path.join(common, 'objects')).isDirectory() ||
      !fs.lstatSync(path.join(common, 'HEAD')).isFile()) throw new Error('仓库不明')
  return digest(['git', employeeIdentity(common)])
}

/** 从工作位置确认最近的仓库。没有仓库时仅认目录自身明确的项目清单。 */
export function projectAt(dir?: string): Project | undefined {
  if (!dir || !path.isAbsolute(dir) || !enabled()) return
  try {
    const start = fs.realpathSync(dir)
    if (!fs.statSync(start).isDirectory()) return
    for (let root = start; path.dirname(root) !== root; root = path.dirname(root)) {
      const key = repository(root)
      if (key) return { root, key }
    }
    if (['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod'].some(name => {
      const file = path.join(start, name)
      return fs.existsSync(file) && fs.lstatSync(file).isFile()
    })) return { root: start, key: digest(['manifest', employeeIdentity(start)]) }
  } catch { /* 不可确认时不共享 */ }
}

/** 项目参数只能缩小到工作目录内，不能藉查询横跨项目。 */
export function selectProject(work: string, requested?: string): Project | undefined {
  if (!requested) return projectAt(work)
  if (!path.isAbsolute(requested)) return
  try {
    const base = fs.realpathSync(work)
    const target = fs.realpathSync(requested)
    const inside = (dir: string) => dir === base || dir.startsWith(base + path.sep)
    if (!inside(target)) return
    const project = projectAt(target)
    if (project && inside(project.root)) return project
  } catch { /* 路径不存在或不可核实 */ }
}
