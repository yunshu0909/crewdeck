import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 员工数据根和 Crewdeck 自己的状态目录。两处分开：带走员工数据时，「你确认过的版本」不跟着走。 */
export interface Place {
  /** 员工数据根，默认 ~/Documents/Crewdeck。 */
  root: string
  /** Crewdeck 自己的状态，默认 ~/Library/Application Support/Crewdeck。 */
  state: string
}

export function expandHome(p: string, home = os.homedir()): string {
  if (p === '~') return home
  if (p.startsWith('~/')) return path.join(home, p.slice(2))
  return p
}

export function crewdeckRoot(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const v = env.CREWDECK_HOME?.trim()
  return v ? path.resolve(expandHome(v, home)) : path.join(home, 'Documents', 'Crewdeck')
}

export function stateRoot(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const v = env.CREWDECK_STATE?.trim()
  return v ? path.resolve(expandHome(v, home)) : path.join(home, 'Library', 'Application Support', 'Crewdeck')
}

export function rootDirs(root: string) {
  return { employees: path.join(root, '员工') }
}

/**
 * 员工在哪个目录干活。只认三种写法，免得文件夹里写死本机路径：
 * 绝对路径、`~/…`、`{根}/…`（Crewdeck 数据根）。别的写法返回 undefined。
 */
export function resolveWorkDir(raw: string, root: string, home = os.homedir()): string | undefined {
  if (raw.startsWith('{根}/')) return path.join(root, raw.slice('{根}/'.length))
  if (raw.startsWith('~/')) return expandHome(raw, home)
  if (path.isAbsolute(raw)) return path.normalize(raw)
  return undefined
}

/** 员工编号就是 `员工/` 下一个真实子目录（不是链接）的名字。 */
export function isSafeId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 200 &&
    !id.startsWith('.') &&
    !/[/\\\0]/.test(id) &&
    id === path.basename(id)
  )
}

export function employeeDirOf(place: Place, id: string): string {
  if (!isSafeId(id)) throw new Error('员工编号不对')
  const dir = path.join(rootDirs(place.root).employees, id)
  let st: fs.Stats
  try {
    st = fs.lstatSync(dir)
  } catch {
    throw new Error(`没有叫「${id}」的员工`)
  }
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`「${id}」不是一个员工文件夹`)
  return dir
}

/** 数据目录按真实路径认（系统原生：大小写不同、经过链接打开同一份数据都算同一个）。状态里按数据目录分开记的东西用它当键。 */
export function rootKey(place: Place): string {
  try {
    return fs.realpathSync.native(place.root)
  } catch {
    return path.resolve(place.root)
  }
}
