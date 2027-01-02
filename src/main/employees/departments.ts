import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { deptKey, deptNameProblem, samePerson, type Dept, type DeptAction, type DeptMove, type DeptPerson, type DeptReply, type DeptState } from '../../shared/departments'
import { folderMark } from '../brains/current'
import { rootDirs, rootKey, type Place } from '../paths'

// 部门（#147）：只记在 Crewdeck 自己的状态目录里，每个数据目录一份，员工文件夹一个字不写。
// 人用「文件夹名＋文件夹身份」一起认：删人、招同名新人都不用来这里清，身份不同自然接不上。
// 窗口只说做了什么，这里读最新的、核对、写，中间不让出：两个请求不会拿到同一份旧记录。

interface Saved { 格式: 1; 版: number; 部门: Dept[] }
/** 总管这边多两样（#168）：一批人按部门名字放（没有就新建，空的是不分；新：只建几个空的），照当时留的那份还原。 */
export type DeptInner = DeptAction | { 做: '放'; 人: Array<DeptPerson & { 到: string }>; 新?: string[] } | { 做: '还原'; 版: number; 部门: Dept[] }
type Read = { 存档: '好' | '坏了' | '读不出'; saved: Saved }

const empty = (): Saved => ({ 格式: 1, 版: 0, 部门: [] })
const isPerson = (x: unknown): x is DeptPerson => {
  const p = x as DeptPerson
  return !!p && typeof p === 'object' && typeof p.员工 === 'string' && !!p.员工 && typeof p.身份 === 'string' && !!p.身份
}
const personKey = (p: DeptPerson) => JSON.stringify([p.员工, p.身份])
const sameList = (a: DeptPerson[], b: DeptPerson[]) => JSON.stringify(a.map(personKey).sort()) === JSON.stringify(b.map(personKey).sort())

/** 形状不对、编号重复、重名、同一人在两处，都算坏了：不猜着修。 */
function parse(text: string): Saved | undefined {
  let o: Saved
  try {
    o = JSON.parse(text) as Saved
  } catch {
    return undefined
  }
  if (!o || typeof o !== 'object' || o.格式 !== 1 || !Number.isSafeInteger(o.版) || o.版 < 0 || !Array.isArray(o.部门)) return undefined
  const ids = new Set<string>()
  const names = new Set<string>()
  const people = new Set<string>()
  for (const d of o.部门) {
    if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !d.id || typeof d.名字 !== 'string' || !d.名字.trim() || !Array.isArray(d.名单)) return undefined
    if (ids.has(d.id) || names.has(deptKey(d.名字))) return undefined
    ids.add(d.id)
    names.add(deptKey(d.名字))
    for (const p of d.名单) {
      if (!isPerson(p) || people.has(personKey(p))) return undefined
      people.add(personKey(p))
    }
  }
  return { 格式: 1, 版: o.版, 部门: o.部门.map(d => ({ id: d.id, 名字: d.名字, 名单: d.名单.map(p => ({ 员工: p.员工, 身份: p.身份 })) })) }
}

function syncDir(dir: string): void {
  const fd = fs.openSync(dir, 'r')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

/** 这次不做，把原因带回窗口。 */
class Refuse extends Error {
  constructor(message: string, readonly more: Pick<DeptReply, '变了' | '换人'> = {}) { super(message) }
}

export class Departments {
  private before?: { 版: number; 部门: Dept[] }
  /** 最近一次真写进去的：照哪份改的、改成什么样。撤销要用的原样只认这个，不另读一遍。 */
  last?: { 版: number; 前: Dept[]; 后: Dept[] }

  /** chief 给总管的文件夹名：他不进部门。 */
  constructor(private place: Place, private chief: () => string | undefined) {}

  private get dir() { return path.join(this.place.state, '部门') }
  private get file() {
    return path.join(this.dir, crypto.createHash('sha256').update(rootKey(this.place)).digest('hex').slice(0, 32) + '.json')
  }

  private load(): Read {
    let raw: Buffer
    try {
      raw = fs.readFileSync(this.file)
    } catch (err) {
      return { 存档: (err as NodeJS.ErrnoException).code === 'ENOENT' ? '好' : '读不出', saved: empty() }
    }
    let saved: Saved | undefined
    try {
      saved = parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)) // 坏了几个字节也算坏，不替换成问号接着用
    } catch {
      // 不是好好的 UTF-8
    }
    return saved ? { 存档: '好', saved } : { 存档: '坏了', saved: empty() }
  }

  /** 名册里能分部门的人：真文件夹、不是总管。分身不在员工目录里，跟着本人走。 */
  people(): DeptPerson[] {
    const base = rootDirs(this.place.root).employees
    let names: string[]
    try {
      names = fs.readdirSync(base)
    } catch {
      return []
    }
    const chief = this.chief()
    return names.flatMap(员工 => {
      if (员工.startsWith('.') || 员工 === chief) return []
      const 身份 = folderMark(path.join(base, 员工))
      return 身份 ? [{ 员工, 身份 }] : []
    })
  }

  read(): DeptState {
    const { 存档, saved } = this.load()
    return this.view(存档, saved)
  }

  private view(存档: DeptState['存档'], saved: Saved): DeptState {
    const 在册 = this.people()
    const here = new Set(在册.map(personKey))
    return { 存档, 版: saved.版, 部门: saved.部门.map(d => {
      const 缺 = d.名单.filter(p => !here.has(personKey(p)))
      return { ...d, 名单: d.名单.filter(p => here.has(personKey(p))), ...(缺.length ? { 缺 } : {}) }
    }), 在册 }
  }

  /** 存着的原样（连这会儿不在名册里的人），留着给「撤销」用。 */
  saved(): { 存档: DeptState['存档']; 版: number; 部门: Dept[] } {
    const { 存档, saved } = this.load()
    return { 存档, 版: saved.版, 部门: saved.部门 }
  }

  act(action: DeptInner): DeptReply {
    const { 存档, saved } = this.load()
    let 新的: string | undefined
    let next: Dept[]
    try {
      if (存档 === '读不出') throw new Refuse('部门的记录这会儿读不出来，没改成')
      if (存档 === '坏了' && action.做 !== '建' && action.做 !== '分好') throw new Refuse('部门的记录坏了，没改成')
      next = saved.部门.map(d => ({ ...d, 名单: [...d.名单] }))
      新的 = this.apply(action, next, saved)
    } catch (err) {
      if (!(err instanceof Refuse)) throw err
      return { 没成: err.message, ...err.more, 现在: this.view(存档, saved) }
    }
    if (存档 === '好' && JSON.stringify(next) === JSON.stringify(saved.部门)) return { ...(新的 ? { 新的 } : {}), 现在: this.view(存档, saved) }
    const after: Saved = { 格式: 1, 版: saved.版 + 1, 部门: next }
    // 写之前照读的时候那套规矩核一遍：写出一份读不回来的，整个侧栏的部门就都没了
    if (!parse(JSON.stringify(after))) return { 没成: '这样改会有重名或一人两处，没改成，部门还是原来的样子', 现在: this.view(存档, saved) }
    try {
      this.write(after, 存档 === '坏了')
    } catch (err) {
      console.error(`[crewdeck] 部门没存上：${(err as Error).message}`)
      return { 没成: '没存上，部门还是原来的样子，再试一次', 现在: this.read() }
    }
    this.last = { 版: after.版, 前: saved.部门, 后: next }
    this.before = action.做 === '撤销' || action.做 === '还原' ? undefined : { 版: after.版, 部门: saved.部门 }
    return { ...(新的 ? { 新的 } : {}), 写了: true, 现在: this.view('好', after) }
  }

  private apply(a: DeptInner, list: Dept[], saved: Saved): string | undefined {
    const here = this.people()
    const find = (id: string) => {
      const d = list.find(x => x.id === id)
      if (!d) throw new Refuse('这个部门刚才已经删掉了')
      return d
    }
    const homeOf = (p: DeptPerson) => list.find(d => d.名单.some(x => samePerson(x, p)))
    /** 要放进 to 的人：先核对还是不是他、是不是还在原来那里，全对得上才动。 */
    const check = (moves: DeptMove[], to?: Dept) => {
      const 换人 = moves.filter(m => !here.some(p => samePerson(p, m))).map(m => m.员工)
      if (换人.length) throw new Refuse(`${换人.join('、')} 已经不是刚才那位了，重新选一下`, { 换人 })
      const 变了 = moves.filter(m => {
        const now = homeOf(m)
        return !(to && now === to) && (now?.id ?? null) !== m.从
      }).map(m => m.员工)
      if (变了.length) throw new Refuse(`${变了.join('、')} 刚才换过部门，没改成。看一下现在的，要改就再点一次`, { 变了 })
    }
    const put = (moves: DeptMove[], to: Dept) => {
      for (const m of moves) {
        const now = homeOf(m)
        if (now === to) continue
        if (now) now.名单 = now.名单.filter(p => !samePerson(p, m))
        to.名单.push({ 员工: m.员工, 身份: m.身份 })
      }
    }
    const named = (name: string, except?: string) => {
      const problem = deptNameProblem(name, list.filter(d => d.id !== except).map(d => d.名字))
      if (problem) throw new Refuse(problem)
      return name.trim()
    }
    const make = (name: string): Dept => ({ id: `d-${crypto.randomUUID()}`, 名字: named(name), 名单: [] })
    switch (a.做) {
      case '建': {
        const d = make(a.名字)
        check(a.加)
        list.push(d)
        put(a.加, d)
        return d.id
      }
      case '改': {
        const d = find(a.id)
        if (a.名字 !== undefined && a.名字.trim() !== d.名字) {
          if (d.名字 !== a.原名) throw new Refuse(`这个部门刚才改名成「${d.名字}」了，没改成。看一下现在的，要改就再点一次`)
          d.名字 = named(a.名字, d.id)
        }
        check(a.加, d)
        d.名单 = d.名单.filter(p => !a.减.some(x => samePerson(x, p))) // 先减后加：又减又加的人算留下
        put(a.加, d)
        if (!sameList(d.名单, a.该有)) throw new Refuse('这个部门刚才变过，没改成。看一下现在的，要改就再点一次')
        return
      }
      case '挪': {
        const d = find(a.到)
        check([a.人], d)
        put([a.人], d)
        return
      }
      case '删': {
        const d = find(a.id)
        if (d.名字 !== a.原名 || !sameList(d.名单.filter(p => here.some(x => samePerson(x, p))), a.名单)) throw new Refuse('这个部门刚才变过，没删。看一下现在的，要删就再点一次')
        list.splice(list.indexOf(d), 1)
        return
      }
      case '排': {
        const d = find(a.id)
        if (a.前 === a.id) return
        list.splice(list.indexOf(d), 1)
        const at = a.前 === null ? list.length : list.findIndex(x => x.id === a.前)
        if (at < 0) throw new Refuse('部门刚才变过，没换成')
        list.splice(at, 0, d)
        return
      }
      case '分好': {
        if (list.length) throw new Refuse('已经有部门了，没有再分一遍')
        const used = new Set<string>()
        for (const row of a.部门) {
          const people = row.名单.filter(p => here.some(x => samePerson(x, p)))
          if (!people.length) continue // 没放人的那一行不建；人刚走光的也算
          if (people.some(p => used.has(personKey(p)) || !used.add(personKey(p)))) throw new Refuse('有人被放进了两个部门，没分成')
          const d = make(row.名字)
          d.名单 = people.map(p => ({ 员工: p.员工, 身份: p.身份 }))
          list.push(d)
        }
        if (!list.length) throw new Refuse('一个部门都没放人，没分成')
        return
      }
      case '放': {
        const 换人 = a.人.filter(m => !here.some(p => samePerson(p, m))).map(m => m.员工)
        if (换人.length) throw new Refuse(`${换人.join('、')} 不在名册里了`, { 换人 })
        for (const name of a.新 ?? []) list.push(make(name))
        for (const m of a.人) {
          let to = m.到 ? list.find(d => deptKey(d.名字) === deptKey(m.到)) : undefined
          if (m.到 && !to) list.push(to = make(m.到))
          const now = homeOf(m)
          if (now === to) continue
          if (now) now.名单 = now.名单.filter(p => !samePerson(p, m))
          to?.名单.push({ 员工: m.员工, 身份: m.身份 })
        }
        return
      }
      case '还原':
        if (saved.版 !== a.版) throw new Refuse('后来又改过，撤销不了')
        list.splice(0, list.length, ...a.部门)
        return
      case '撤销':
        if (!this.before || this.before.版 !== a.版 || saved.版 !== a.版) throw new Refuse('后来又变过，撤销不了了')
        list.splice(0, list.length, ...this.before.部门)
    }
  }

  private write(data: Saved, rebuild: boolean): void {
    fs.mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.file}.${process.pid}.${crypto.randomUUID()}.tmp`
    try {
      const fd = fs.openSync(tmp, 'wx')
      try {
        fs.writeFileSync(fd, JSON.stringify(data, null, 2))
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      if (rebuild) {
        // 坏的那份先原样留一份；它在换掉之前一直在原位，中途断了重开还是「坏了」，不会变成没分过
        const keep = `${this.file.slice(0, -5)}.坏了-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
        fs.copyFileSync(this.file, keep, fs.constants.COPYFILE_EXCL)
        const kept = fs.openSync(keep, 'r')
        try { fs.fsyncSync(kept) } finally { fs.closeSync(kept) }
        syncDir(this.dir)
      }
      fs.renameSync(tmp, this.file)
    } catch (err) {
      fs.rmSync(tmp, { force: true })
      throw err
    }
    try {
      syncDir(this.dir)
    } catch (err) {
      // 新的已经换上了，只是没催着落盘：不报「没存上」
      console.error(`[crewdeck] 部门已存，文件夹没同步：${(err as Error).message}`)
    }
  }
}
