import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { currentBrain, employeeIdentity, setCurrentBrain } from '../brains/current'
import { appendEntry } from '../conversation/log'
import { SETTINGS_FILE, readBrainSettings } from '../employees/brain-settings'
import { noticeEmployee } from '../employees/moved'
import type { EmployeeRecord } from '../employees/store'
import { createInside, safePath } from '../employees/writer'
import { listMemory } from '../memory/store'
import { employeeDirOf, isSafeId, rootKey, type Place } from '../paths'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const PREFIX = '.clone-'

export function isClone(id: string): boolean {
  return id.startsWith(PREFIX)
}

interface Clone {
  uuid: string
  number: number
  opened: string
  identity: string
}

interface Group {
  identity: string
  firstMemory?: string
  clones: Clone[]
  deleting?: { ownerPath: string; instancePaths: string[] }
}

interface Roster {
  version: 1
  owners: Record<string, Group>
}

export interface CloneTarget {
  id: string
  dir: string
  ownerId: string
  ownerDir: string
  number: number
  identity: string
}

function fileOf(place: Place): string {
  const key = crypto.createHash('sha256').update(rootKey(place)).digest('hex')
  return path.join(place.state, '分身', key + '.json')
}

function read(place: Place): Roster {
  try {
    const value = JSON.parse(fs.readFileSync(fileOf(place), 'utf8')) as Roster
    if (value?.version !== 1 || !value.owners || typeof value.owners !== 'object' || Array.isArray(value.owners)) {
      throw new Error('分身名单格式不对')
    }
    for (const [id, group] of Object.entries(value.owners)) {
      if (!isSafeId(id) || typeof group?.identity !== 'string' || !Array.isArray(group.clones) ||
          group.clones.some((c) => !UUID.test(c?.uuid) || !Number.isSafeInteger(c.number) || c.number < 2 ||
            typeof c.opened !== 'string' || typeof c.identity !== 'string')) throw new Error('分身名单有一条读不出')
    }
    return value
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, owners: {} }
    throw err
  }
}

function save(place: Place, roster: Roster): void {
  const file = fileOf(place)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    fs.writeFileSync(temp, JSON.stringify(roster) + '\n', { flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

function groupOf(roster: Roster, ownerId: string, ownerDir: string): Group | undefined {
  const group = Object.hasOwn(roster.owners, ownerId) ? roster.owners[ownerId] : undefined
  return group?.identity === employeeIdentity(ownerDir) ? group : undefined
}

function target(ownerId: string, ownerDir: string, clone: Clone): CloneTarget {
  const dir = safePath(ownerDir, path.join('分身', clone.uuid))
  if (!fs.lstatSync(dir).isDirectory() || clone.identity !== employeeIdentity(dir)) throw new Error('这个分身的文件夹已换')
  return { id: PREFIX + clone.uuid, dir, ownerId, ownerDir, number: clone.number, identity: clone.identity }
}

export function listClones(place: Place, ownerId: string, ownerDir: string): CloneTarget[] {
  try {
    return (groupOf(read(place), ownerId, ownerDir)?.clones ?? [])
      .toSorted((a, b) => a.number - b.number)
      .flatMap((clone) => {
        try { return [target(ownerId, ownerDir, clone)] } catch { return [] }
      })
  } catch {
    return []
  }
}

export function findClone(place: Place, id: string): CloneTarget {
  const uuid = id.slice(PREFIX.length)
  if (!isClone(id) || !UUID.test(uuid)) throw new Error('分身编号不对')
  for (const [ownerId, group] of Object.entries(read(place).owners)) {
    const clone = group.clones.find((c) => c.uuid === uuid)
    if (!clone) continue
    const ownerDir = employeeDirOf(place, ownerId)
    if (group.identity === employeeIdentity(ownerDir)) return target(ownerId, ownerDir, clone)
  }
  throw new Error('这个分身已经关掉了')
}

/** 本人已经在跑的会话从第一次开分身时的位置接着读共享记忆。 */
export function memoryBaseline(place: Place, id: string, dir: string): string | undefined {
  try {
    return groupOf(read(place), id, dir)?.firstMemory
  } catch {
    return undefined
  }
}

export function openClone(place: Place, owner: EmployeeRecord): CloneTarget {
  if (!owner.config || isClone(owner.id)) throw new Error('只能从本人开分身')
  const roster = read(place)
  const group = groupOf(roster, owner.id, owner.dir) ?? {
    identity: employeeIdentity(owner.dir),
    firstMemory: listMemory(owner.dir, 1).at(-1)?.文件 ?? '',
    clones: []
  }
  const used = new Set(group.clones.map((clone) => clone.number))
  let number = 2
  while (used.has(number)) number++
  const uuid = crypto.randomUUID()
  const opened = new Date()
  const dir = safePath(owner.dir, path.join('分身', uuid), { makeParents: true })
  fs.mkdirSync(dir)
  try {
    const identity = employeeIdentity(dir)
    const brain = currentBrain(place.state, owner.dir, owner.config)
    createInside(dir, SETTINGS_FILE, JSON.stringify(readBrainSettings(owner.dir), null, 2) + '\n')
    setCurrentBrain(place.state, dir, brain, undefined, identity)
    noticeEmployee(place.state, dir, false)
    createInside(dir, '分身.md', `# ${owner.config.名字} · ${number}\n\n开出时间：${opened.toISOString()}\n`)
    appendEntry(dir, '标记', `从「${owner.config.名字}」开出来的分身 · 记忆、做事方法和本人是同一份`, opened, { 分身开场: true })
    const clone = { uuid, number, opened: opened.toISOString(), identity }
    roster.owners = { ...roster.owners, [owner.id]: { ...group, clones: [...group.clones, clone] } }
    save(place, roster)
    return { id: PREFIX + uuid, dir, ownerId: owner.id, ownerDir: owner.dir, number, identity }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

/** 提交关停只释放名单中的显示号，实例目录是对话档案。 */
export function closeClone(place: Place, clone: CloneTarget): void {
  const roster = read(place)
  const group = groupOf(roster, clone.ownerId, clone.ownerDir)
  if (!group) throw new Error('分身所属的员工已换')
  group.clones = group.clones.filter((c) => PREFIX + c.uuid !== clone.id)
  save(place, roster)
}

/** 删除本人前核对实例目录。目录暂时读不出时保留原名单。 */
export function clonesForRemoval(place: Place, id: string, dir: string): CloneTarget[] {
  return (groupOf(read(place), id, dir)?.clones ?? []).map((clone) => target(id, dir, clone))
}

export function markOwnerRemoval(place: Place, id: string, dir: string): string | undefined {
  const roster = read(place)
  const group = groupOf(roster, id, dir)
  if (!group) return undefined
  group.deleting = {
    ownerPath: fs.realpathSync(dir),
    instancePaths: group.clones.map((clone) => target(id, dir, clone).dir)
  }
  save(place, roster)
  return group.identity
}

/** 清掉删除意图；只处理同一个员工文件夹，不能误清同名后来者。 */
export function settleOwnerRemoval(place: Place, id: string, identity: string, removed: boolean): void {
  const roster = read(place)
  const group = roster.owners[id]
  if (group?.identity !== identity || !group.deleting) return
  if (removed) delete roster.owners[id]
  else delete group.deleting
  save(place, roster)
}

export function interruptedRemovals(place: Place): Array<{ id: string; identity: string; clones: CloneTarget[] }> {
  const roster = read(place)
  const base = path.join(place.root, '员工')
  const realBase = fs.realpathSync(base)
  const visible = new Set(fs.readdirSync(base))
  return Object.entries(roster.owners).flatMap(([id, group]) => {
    const intent = group.deleting
    if (!intent || visible.has(id) || intent.ownerPath !== path.join(realBase, id)) return []
    try {
      fs.lstatSync(path.join(base, id))
      return []
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return []
    }
    const clones = group.clones.map((item) => ({
      id: PREFIX + item.uuid, dir: path.join(intent.ownerPath, '分身', item.uuid),
      ownerId: id, ownerDir: intent.ownerPath, number: item.number, identity: item.identity
    }))
    if (!Array.isArray(intent.instancePaths) || clones.some((clone) => !intent.instancePaths.includes(clone.dir))) return []
    return [{ id, identity: group.identity, clones }]
  })
}
