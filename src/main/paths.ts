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

/** 只在家目录真的是路径前缀时才缩成 ~（别把路径中间的 /Users/… 也换掉）。 */
export function shortHome(p: string, home = os.homedir()): string {
  if (p === home) return '~'
  if (p.startsWith(home + path.sep)) return `~${p.slice(home.length)}`
  return p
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
  return { employees: path.join(root, '员工'), /** 删掉的员工留底（#168）：和在册的一样，谁的工作目录都不能放进来。 */ kept: path.join(root, '删掉的员工') }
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

/**
 * 逐级用 lstatSync 上溯最近已存在的磁盘节点，区分普通未创建子路径（ENOENT）与软链/权限/循环异常：
 * 已存在的节点（含软链本身）必须能经 realpathSync.native 解析为真实目录，断链、循环软链、普通文件一律返回 undefined（拒绝启动）。
 * 在默认大小写不敏感的平台（macOS / Windows）统一折叠大小写用于安全隔离比对。
 */
function canonicalIsolationKey(rawPath: string): string | undefined {
  const abs = path.resolve(rawPath)
  const tail: string[] = []
  let cur = abs
  while (true) {
    try {
      fs.lstatSync(cur)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        const parent = path.dirname(cur)
        if (parent === cur) return undefined
        tail.unshift(path.basename(cur))
        cur = parent
        continue
      }
      return undefined
    }
    try {
      const realBase = fs.realpathSync.native(cur)
      if (!fs.statSync(realBase).isDirectory()) return undefined
      const joined = tail.length ? path.join(realBase, ...tail) : realBase
      return process.platform === 'darwin' || process.platform === 'win32' ? joined.toLowerCase() : joined
    } catch {
      return undefined
    }
  }
}

function isSameOrInside(candidate: string, target: string): boolean {
  const rel = path.relative(target, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
}

function isOverlappingPath(a: string, b: string): boolean {
  return isSameOrInside(a, b) || isSameOrInside(b, a)
}

/**
 * 未打包开发模式与测试模式防呆：禁止在未显式授权时回退或指向用户真实的 ~/Documents/Crewdeck 与状态目录。
 * 返回空表示安全放行；返回错误文案表示必须立即退出（exit 2）。
 */
export function checkUnpackagedIsolation(opts: {
  isPackaged: boolean
  env?: NodeJS.ProcessEnv
  home?: string
  systemHome?: () => string
}): string | undefined {
  const env = opts.env ?? process.env
  const home = opts.home ?? env.HOME?.trim() ?? os.homedir()
  const isTest = env.CREWDECK_TEST === '1'
  const allowReal = !isTest && env.CREWDECK_ALLOW_REAL_DATA === '1'
  if (opts.isPackaged && !isTest) return undefined
  if (allowReal) return undefined

  const rawHome = env.CREWDECK_HOME?.trim()
  const rawState = env.CREWDECK_STATE?.trim()
  if (!rawHome || !rawState) {
    return '未打包或测试模式必须同时设置隔离的 CREWDECK_HOME 和 CREWDECK_STATE，免得碰到真数据（如需在开发模式直连真实目录请显式设置 CREWDECK_ALLOW_REAL_DATA=1）'
  }
  let sysHome: string
  try {
    sysHome = (opts.systemHome ? opts.systemHome() : os.userInfo().homedir)?.trim()
  } catch {
    return '无法可靠获取系统账户家目录以校验 CREWDECK_HOME / CREWDECK_STATE 隔离，已拒绝启动以免碰到真数据'
  }
  if (!sysHome || !home) {
    return '无法可靠获取系统账户家目录以校验 CREWDECK_HOME / CREWDECK_STATE 隔离，已拒绝启动以免碰到真数据'
  }
  const resolvedHome = canonicalIsolationKey(expandHome(rawHome, home))
  const resolvedState = canonicalIsolationKey(expandHome(rawState, home))
  const protectedHomes = new Set<string>([home, sysHome])
  if (!resolvedHome || !resolvedState) {
    return '无法可靠校验 CREWDECK_HOME / CREWDECK_STATE 的真实隔离路径，已拒绝启动以免碰到真数据'
  }
  for (const h of protectedHomes) {
    const homeKey = canonicalIsolationKey(h)
    const realHome = canonicalIsolationKey(path.join(h, 'Documents', 'Crewdeck'))
    const realState = canonicalIsolationKey(path.join(h, 'Library', 'Application Support', 'Crewdeck'))
    if (!homeKey || !realHome || !realState) {
      return '无法可靠校验 CREWDECK_HOME / CREWDECK_STATE 的真实隔离路径，已拒绝启动以免碰到真数据'
    }
    if (
      resolvedHome === homeKey ||
      resolvedState === homeKey ||
      isSameOrInside(resolvedHome, realHome) ||
      isSameOrInside(resolvedHome, realState) ||
      isSameOrInside(resolvedState, realHome) ||
      isSameOrInside(resolvedState, realState)
    ) {
      return '开发或测试模式的 CREWDECK_HOME / CREWDECK_STATE 不能指向用户真实目录，免得碰到真数据（请改用独立临时目录）'
    }
  }
  if (isOverlappingPath(resolvedHome, resolvedState)) {
    return '未打包或测试模式的 CREWDECK_HOME 与 CREWDECK_STATE 必须使用两个彼此独立的隔离目录'
  }
  return undefined
}

/** 数据目录按真实路径认（系统原生：大小写不同、经过链接打开同一份数据都算同一个）。状态里按数据目录分开记的东西用它当键。 */
export function rootKey(place: Place): string {
  try {
    return fs.realpathSync.native(place.root)
  } catch {
    return path.resolve(place.root)
  }
}
