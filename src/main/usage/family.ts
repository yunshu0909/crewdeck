import type { CloneAttribution, CloneOwnerRecord } from '../clones/store'
import type { 名册结果, 员工总量, 分身用量, 来路名, 来路项, 大脑模型项 } from '../../shared/usage'
import { fourTotal, normalizeFour, type DayFile, type DayRows } from './types'
import { BRAIN_NAMES, type BrainId } from '../../shared/types'

// 用量页的「一家人」：本人 + 名下所有分身。旧日文件不改写，读的时候照分身归属认；
// 主人行总量 = 本人 + 名下全部分身，展开再按分身身份分列。

const ROUTE_ORDER: 来路名[] = ['主对话', '后台帮手', '子代理', '另起命令行']

export interface 家庭成员 {
  身份: string
  名字: string
  本人?: true
  总量: number
  开于?: string
  编号?: number
}

export interface 家庭 {
  主人: string
  名字: string
  总量: number
  成员: 家庭成员[]
}

function isUnknownClone(identity: string, name: string): boolean {
  return identity.startsWith('.clone-') || name.startsWith('.clone-')
}

function ownerNameOf(owner: string, attr: CloneAttribution, file?: DayRows, roster?: 名册结果): string {
  if (roster && !roster.读不出) {
    const known = roster.名单.find((x) => x.身份 === owner)?.名字
    if (known) return known
  }
  const direct = file?.员工?.[owner]?.名字
  if (direct && !direct.startsWith('.clone-')) return direct
  for (const record of attr.名单) {
    if (record.主人身份 === owner && record.名字) return record.名字
  }
  const record = attr.名单.find((x) => x.主人身份 === owner)
  return record?.主人 ?? owner
}

function openedLabel(iso: string | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(ms))
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? ''
  return `${get('month')}月${get('day')}日 ${get('hour')}:${get('minute')}:${get('second')}`
}

function baseLabel(ownerName: string, record: CloneOwnerRecord): string {
  return record.编号 === undefined ? '历史分身（编号未知）' : `${ownerName} · ${record.编号}`
}

/** 同一天两个同号分身：名字照界面叫法；重名时补到秒，秒也相同再按稳定顺序分段。不合并。 */
function memberNames(ownerName: string, records: CloneOwnerRecord[]): Map<string, string> {
  const labels = new Map<string, string>()
  const groups = new Map<string, CloneOwnerRecord[]>()
  for (const record of records) {
    const label = baseLabel(ownerName, record)
    const list = groups.get(label) ?? []
    list.push(record)
    groups.set(label, list)
  }
  for (const [label, list] of groups) {
    if (list.length <= 1) {
      labels.set(list[0]!.分身身份, label)
      continue
    }
    // 先按显示的「开到秒」分组；秒一样、毫秒不同的也当成同名，再用稳定顺序分段。
    const whens = list.map((record) => openedLabel(record.开于) || '旧')
    const counts = new Map<string, number>()
    for (const when of whens) counts.set(when, (counts.get(when) ?? 0) + 1)
    const seen = new Map<string, number>()
    list.forEach((record, index) => {
      const when = whens[index]!
      const nth = (seen.get(when) ?? 0) + 1
      seen.set(when, nth)
      const tie = (counts.get(when) ?? 0) > 1 ? ` · 第 ${nth} 段` : ''
      labels.set(record.分身身份, `${label}（${when} 开的${tie}）`)
    })
  }
  return labels
}

/** 主人名下当前/历史的分身记录，按显示号和开出时间排。 */
export function clonesOf(owner: string, attr: CloneAttribution): CloneOwnerRecord[] {
  return attr.名单
    .filter((record) => record.主人身份 === owner)
    .toSorted((a, b) =>
      (a.编号 ?? Number.MAX_SAFE_INTEGER) - (b.编号 ?? Number.MAX_SAFE_INTEGER) ||
      (a.开于 ?? '').localeCompare(b.开于 ?? '') ||
      a.分身身份.localeCompare(b.分身身份)
    )
}

export function familyOf(owner: string, file: DayRows | undefined, attr: CloneAttribution, roster?: 名册结果): 家庭 {
  const records = clonesOf(owner, attr)
  const ownerName = ownerNameOf(owner, attr, file, roster)
  const ownerRow = file?.员工?.[owner]
  const ownerTotal = ownerRow ? fourTotal(normalizeFour(ownerRow.合计)) : 0
  const cloneEntries = new Map<string, number>()
  for (const record of records) {
    const row = file?.员工?.[record.分身身份]
    cloneEntries.set(record.分身身份, row ? fourTotal(normalizeFour(row.合计)) : 0)
  }
  // 升级前记在本人名下的旧主对话：会话号能对上分身的，把这笔小计移回那个分身；
  // 它派出的子代理有独立会话号，沿「上一层」父会话关系一起移回，覆盖多层。只移一次。
  const allSessions = Array.isArray(file?.会话小计) ? file.会话小计 : []
  const allByKey = new Map<string, (typeof allSessions)[number]>()
  for (const session of allSessions) {
    const key = `${session.大脑}\0${session.会话号}`
    if (!allByKey.has(key)) allByKey.set(key, session)
  }
  const memo = new Map<string, string | undefined>()
  const resolve = (key: string, depth = 0): string | undefined => {
    if (memo.has(key)) return memo.get(key)
    if (depth > 50) return undefined
    const record = attr.按会话.get(key) ?? attr.按会话号.get(key.slice(key.indexOf('\0') + 1))
    if (record && record.主人身份 === owner) {
      memo.set(key, record.分身身份)
      return record.分身身份
    }
    const session = allByKey.get(key)
    const parent = session?.上一层
    let found: string | undefined
    if (parent) found = resolve(`${session!.大脑}\0${parent}`, depth + 1)
    memo.set(key, found)
    return found
  }
  const moved = new Map<string, number>()
  for (const session of allSessions) {
    if (session.员工身份 !== owner) continue
    const member = resolve(`${session.大脑}\0${session.会话号}`)
    if (!member) continue
    moved.set(member, (moved.get(member) ?? 0) + session.总量)
  }
  const movedFromOwner = [...moved.values()].reduce((a, n) => a + n, 0)
  const cloneTotal = [...cloneEntries.values()].reduce((a, n) => a + n, 0)
  const 自己 = Math.max(0, ownerTotal - movedFromOwner)
  const usedRecords = records.filter((record) => (cloneEntries.get(record.分身身份) ?? 0) + (moved.get(record.分身身份) ?? 0) > 0)
  // 只给这天真有量、又同号的分身加开出时间；只有一个「· 2」时不啰嗦。
  const labels = memberNames(ownerName, usedRecords)
  const cloneMembers: 家庭成员[] = []
  for (const record of records) {
    const total = (cloneEntries.get(record.分身身份) ?? 0) + (moved.get(record.分身身份) ?? 0)
    if (total <= 0) continue
    cloneMembers.push({
      身份: record.分身身份,
      名字: labels.get(record.分身身份) ?? baseLabel(ownerName, record),
      总量: total,
      ...(record.编号 !== undefined ? { 编号: record.编号 } : {}),
      ...(record.开于 ? { 开于: record.开于 } : {})
    })
  }
  // 有分身用量时「本人」也在分列里（哪怕这天是 0），分列加起来才对得上主人行。
  const members: 家庭成员[] = []
  if (cloneMembers.length || 自己 > 0) members.push({ 身份: owner, 名字: '本人', 本人: true, 总量: 自己 })
  members.push(...cloneMembers)
  return { 主人: owner, 名字: ownerName, 总量: ownerTotal + cloneTotal, 成员: members }
}

/** 「谁用的」一行：分身身份的行并进主人；认不出主人的旧行保留金额，但不猜归属。 */
export function mergeEmployees(file: DayRows | undefined, attr: CloneAttribution, roster?: 名册结果): 员工总量[] {
  const byOwner = new Map<string, number>()
  const others = new Map<string, { 名字: string; 总量: number }>()
  const familyOwners = new Set(attr.名单.map((record) => record.主人身份))
  for (const [identity, row] of Object.entries(file?.员工 ?? {})) {
    const total = fourTotal(normalizeFour(row?.合计))
    if (total <= 0) continue
    const record = attr.按身份.get(identity)
    if (record) {
      byOwner.set(record.主人身份, (byOwner.get(record.主人身份) ?? 0) + total)
      continue
    }
    if (familyOwners.has(identity)) {
      byOwner.set(identity, (byOwner.get(identity) ?? 0) + total)
      continue
    }
    const name = typeof row?.名字 === 'string' && row.名字 ? row.名字 : identity
    others.set(identity, { 名字: isUnknownClone(identity, name) ? '归属待确认的分身' : name, 总量: total })
  }
  const out: 员工总量[] = []
  for (const [identity, total] of byOwner) out.push({ 身份: identity, 名字: ownerNameOf(identity, attr, file, roster), 总量: total })
  for (const [identity, row] of others) out.push({ 身份: identity, 名字: row.名字, 总量: row.总量 })
  out.sort((a, b) => b.总量 - a.总量 || a.名字.localeCompare(b.名字, 'zh') || a.身份.localeCompare(b.身份))
  return out
}

export function familyIdentities(owner: string, attr: CloneAttribution): Set<string> {
  return new Set([owner, ...clonesOf(owner, attr).map((record) => record.分身身份)])
}

/** 按来路和「大脑 · 模型」合并一家人的用量；同一会话只出现一次。 */
export function usageOfFamily(file: DayRows | undefined, identities: Set<string>): { 来路: 来路项[]; 大脑模型: 大脑模型项[] } {
  if (!file) return { 来路: [], 大脑模型: [] }
  const byRoute = new Map<来路名, { 会话数: number; 总量: number }>()
  for (const session of Array.isArray(file.会话小计) ? file.会话小计 : []) {
    if (!identities.has(session.员工身份)) continue
    const n = typeof session.总量 === 'number' && Number.isFinite(session.总量) ? session.总量 : fourTotal(normalizeFour(session))
    if (n <= 0) continue
    const route: 来路名 = typeof session.层级 === 'number' && session.层级 >= 2 ? '子代理' : (session.来路 as 来路名)
    if (!ROUTE_ORDER.includes(route)) continue
    const cur = byRoute.get(route) ?? { 会话数: 0, 总量: 0 }
    cur.会话数 += 1
    cur.总量 += n
    byRoute.set(route, cur)
  }
  const 来路: 来路项[] = ROUTE_ORDER.filter((r) => (byRoute.get(r)?.会话数 ?? 0) > 0).map((名) => ({ 名, ...byRoute.get(名)! }))
  const byModel = new Map<string, 大脑模型项>()
  for (const identity of identities) {
    const employee = file.员工?.[identity]
    for (const [brain, b] of Object.entries(employee?.大脑 ?? {})) {
      for (const [模型, routes] of Object.entries((b as { 模型?: Record<string, Record<string, unknown>> })?.模型 ?? {})) {
        let n = 0
        for (const leaf of Object.values(routes ?? {})) n += fourTotal(normalizeFour(leaf))
        if (n <= 0) continue
        const key = `${brain}\0${模型}`
        const cur = byModel.get(key)
        if (cur) cur.总量 += n
        else byModel.set(key, { 大脑: brain as BrainId, 名字: brainName(brain), 模型, 总量: n })
      }
    }
  }
  const 大脑模型 = [...byModel.values()].sort((a, b) => b.总量 - a.总量 || a.名字.localeCompare(b.名字, 'zh') || a.模型.localeCompare(b.模型, 'zh'))
  return { 来路, 大脑模型 }
}

function brainName(id: string): string {
  return BRAIN_NAMES[id as BrainId] ?? id
}

/** 展开时给窗口的分列；没有分身（或分身这天没用量）就不给这一块。 */
export function memberRows(family: 家庭): 分身用量[] | undefined {
  if (family.成员.length <= 1) return undefined
  return family.成员.map((member) => ({
    身份: member.身份,
    名字: member.名字,
    总量: member.总量,
    ...(member.本人 ? { 本人: true } : {})
  }))
}

/** 30 天的小柱子：把一家人的日合计加起来。 */
export function dayTotalOf(file: DayFile | undefined, identities: Set<string>): number {
  let total = 0
  for (const identity of identities) {
    const row = file?.员工?.[identity]
    if (row) total += fourTotal(normalizeFour(row.合计))
  }
  return total
}

