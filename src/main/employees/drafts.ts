import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isSafeId, resolveWorkDir, rootDirs, type Place } from '../paths'
import { clearSession } from '../brains/sessions'
import { allowedBrains } from '../brains/current'
import { acceptGuard, userOnlyFiles } from './guard'
import { clearMoved, noticeEmployee } from './moved'
import { redact } from '../conversation/redact'
import { listEmployees, readEmployee } from './store'
import { FIXED_BRIEF_FILE, readFixedBrief } from './fixed-brief'
import type { BrainId } from '../../shared/types'
import { guardedDirs } from './work-dir'

// 总管起草的员工：放在数据根下「总管的桌面/草稿/<文件夹>/」。你在窗口里看过、点「入职」，
// Crewdeck 才把它挪进员工名册——你看的这一版就算过目了。Crewdeck 只查格式、挪文件，不替你定要不要。

export interface DraftSummary {
  起草于?: number
  id: string
  名字: string
  头衔: string
  主脑?: BrainId
  能换成?: BrainId[]
  工作目录?: string
  我是谁: string
  /** 方法文件夹里的文件（相对员工文件夹）。 */
  方法: string[]
  /** 入职时一起认下的设置原文：员工.json、可选的大脑设置和派活固定交代。 */
  设置原文: string
  /** 入职前查出的问题；空的才能入职。 */
  问题: string[]
  /** 你看到的这一版：点「入职」时原样带回来，草稿之后又改过就要你重新看。 */
  凭据: string
}

export function draftsDir(root: string): string {
  return path.join(root, '总管的桌面', '草稿')
}

/** 草稿里所有东西（相对路径 + 内容）算一个指纹；链接、读不出的也算进去。 */
function fingerprint(dir: string): { 凭据: string; 链接: string[] } {
  const h = crypto.createHash('sha256')
  const links: string[] = []
  const walk = (rel: string) => {
    const abs = path.join(dir, rel)
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) {
        links.push(r)
        h.update(`L:${r}\0`)
      } else if (e.isDirectory()) {
        h.update(`D:${r}\0`)
        walk(r)
      } else if (e.isFile()) {
        let shared = false
        try {
          shared = fs.lstatSync(path.join(dir, r)).nlink > 1 // 硬链接：和别处是同一个文件
        } catch {
          shared = false
        }
        if (shared) links.push(r)
        h.update(`F:${r}\0`)
        try {
          h.update(fs.readFileSync(path.join(dir, r)))
        } catch {
          h.update('读不出')
        }
        h.update('\0')
      }
    }
  }
  walk('')
  return { 凭据: h.digest('hex').slice(0, 32), 链接: links }
}

/** 这个子文件夹里除了模板本来就有的，还有没有东西。 */
function extras(dir: string, sub: string, allowed: string[]): string[] {
  try {
    return (fs.readdirSync(path.join(dir, sub), { recursive: true }) as string[]).filter((f) => {
      const full = path.join(dir, sub, f)
      try {
        if (fs.lstatSync(full).isDirectory()) return false
      } catch {
        return true
      }
      return !allowed.includes(f) && path.basename(f) !== '.keep'
    })
  } catch {
    return []
  }
}

function inside(p: string, dir: string): boolean {
  const rel = path.relative(dir, p)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function realOr(p: string): string {
  // 系统原生的真实路径：大小写别名、链接都换成真正那一个；还不存在的，往上找到存在的那一级再拼回去
  let cur = p
  const rest: string[] = []
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest).normalize('NFC')
    } catch {
      const up = path.dirname(cur)
      if (up === cur) return p
      rest.unshift(path.basename(cur))
      cur = up
    }
  }
}
const lower = (p: string) => p.toLowerCase()

function summarizeDraft(place: Place, id: string, dir: string, template?: string): DraftSummary {
  // 读的时候总管正好在改：前后凭据对不上就重读，显示的内容和凭据出自同一版
  for (let i = 0; i < 4; i++) {
    const before = fingerprint(dir).凭据
    const d = summarizeOnce(place, id, dir, template)
    if (d.凭据 === before) return d
  }
  const d = summarizeOnce(place, id, dir, template)
  return { ...d, 问题: [...d.问题, '总管还在改这份草稿：等它改完再看'] }
}

function summarizeOnce(place: Place, id: string, dir: string, template?: string): DraftSummary {
  const rec = readEmployee(id, dir)
  const problems = [...rec.problems]
  // ZCode 已经下线：老员工照宽松读法打开，新草稿写它就不让入职，让总管改成还在的三家之一。
  if (rec.旧ZCode?.length) {
    const where = rec.旧ZCode.map((x) => `「${x}」`).join('、')
    problems.push(`员工.json 的${where}里写着 ZCode，这一版不再支持：让总管改成 claude、codex 或 dsh 之一（名册里的老员工会自动换到别的大脑）`)
  }
  const fp = fingerprint(dir)
  if (fp.链接.length) problems.push(`草稿里有链接（${fp.链接.slice(0, 3).join('、')}），为安全起见不收：换成真的文件（复制一份，不要链接过来）`)
  const roster = listEmployees(place)
  if (!isSafeId(id)) problems.push('文件夹名不对')
  // Mac 上文件夹名不分大小写：Editor 和 editor 算重名
  const same = (a: string, b: string) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase()
  if (roster.some((e) => same(e.id, id))) problems.push(`已经有一个文件夹叫「${id}」的员工了（大小写不同也算）：换个文件夹名`)
  const name = rec.config?.名字
  if (name && roster.some((e) => same(e.config?.名字 ?? e.id, name))) problems.push(`名字「${name}」和已有的员工重了：换个名字`)
  const raw = rec.config?.工作目录
  if (raw !== undefined) {
    const work = resolveWorkDir(raw, place.root)
    if (!work) problems.push(`工作目录「${raw}」写法不对：要以 /、~/ 或 {根}/ 开头`)
    else {
      const real = realOr(work)
      const guarded = [...guardedDirs(place), realOr(draftsDir(place.root))]
      if (guarded.some((g) => inside(lower(real), lower(g)))) problems.push(`工作目录「${raw}」在员工文件夹、删掉的员工留底、草稿或 Crewdeck 状态里面：换一个`)
      else if (guarded.some((g) => inside(lower(g), lower(real)))) problems.push(`工作目录「${raw}」把 Crewdeck 的数据也包在里面了：换一个更里层的文件夹`)
      else if (fs.existsSync(work) && !fs.statSync(work).isDirectory()) problems.push(`工作目录「${raw}」是一个文件，不是文件夹`)
      else if (!raw.startsWith('{根}/')) {
        let ok = false
        try {
          ok = fs.statSync(work).isDirectory()
        } catch {
          ok = false
        }
        if (!ok) problems.push(`工作目录「${raw}」不存在：先建好这个文件夹，或者写成 {根}/… 让 Crewdeck 自动建`)
      }
    }
  }
  // 记忆不经你过目、对话交接是过往：新员工这几样必须是空的（模板本来就有的除外）
  // 模板自带的那几个文件（MEMORY.md、记录.md）内容也要和模板一样：防止把旧员工的记忆、记录夹带进来
  if (template) {
    // 后台还在拷模板时：员工.json 原样还是空白模板，别让老板把「新员工」直接入职
    try {
      const mine = fs.readFileSync(path.join(dir, '员工.json'), 'utf8')
      const blank = fs.readFileSync(path.join(template, '员工.json'), 'utf8')
      if (mine === blank) problems.push('员工.json 还是空白模板：名字、头衔、主脑、工作目录都没写')
    } catch {
      // 读不出上面已经会说
    }
    for (const f of ['记忆/MEMORY.md', '工作记录/记录.md']) {
      let a: string | undefined
      let b: string | undefined
      try {
        a = fs.readFileSync(path.join(dir, f), 'utf8')
      } catch {
        a = undefined
      }
      try {
        b = fs.readFileSync(path.join(template, f), 'utf8')
      } catch {
        b = undefined
      }
      if (a !== undefined && b !== undefined && a !== b) problems.push(`${f} 和空白模板里的不一样（可能带着旧员工的东西）：换回模板里那份`)
    }
  }
  if (/（名字）|（一句话说我是干什么的）/.test(rec.whoami)) problems.push('我是谁.md 还是空白模板：先写清它是谁、管什么')
  const mem = extras(dir, '记忆', ['MEMORY.md'])
  if (mem.length) problems.push(`记忆里有东西（${mem.slice(0, 3).join('、')}）：新员工的记忆要是空的（记忆不经你过目）`)
  const talk = extras(dir, '对话', [])
  if (talk.length) problems.push(`对话里有东西（${talk.slice(0, 3).join('、')}）：新员工的对话要是空的`)
  const hand = extras(dir, '交接', [])
  if (hand.length) problems.push(`交接里有东西（${hand.slice(0, 3).join('、')}）：新员工的交接要是空的`)
  const logs = extras(dir, '工作记录', ['记录.md'])
  if (logs.length) problems.push(`工作记录里有东西（${logs.slice(0, 3).join('、')}）：新员工的工作记录要是空的`)
  for (const sub of ['对话', '记忆', '交接', '工作记录', '方法']) {
    try {
      if (!fs.lstatSync(path.join(dir, sub)).isDirectory()) problems.push(`「${sub}」应该是一个文件夹`)
    } catch {
      // 没有就算了（第一次用时 Crewdeck 会建）
    }
  }
  const files = userOnlyFiles(dir)
  let fixedBrief: string | undefined
  try {
    fixedBrief = readFixedBrief(dir)
  } catch (error) {
    problems.push((error as Error).message)
  }
  const settings = ['员工.json', '大脑设置.json'].map((file) => {
    try {
      return `── ${file} ──\n${redact(fs.readFileSync(path.join(dir, file), 'utf8').trim())}`
    } catch {
      return ''
    }
  })
  if (fixedBrief) settings.push(`── ${FIXED_BRIEF_FILE} ──\n${redact(fixedBrief)}`)
  return {
    id,
    起草于: fs.lstatSync(dir, { throwIfNoEntry: false })?.birthtimeMs,
    名字: redact(name ?? id),
    头衔: redact(rec.config?.头衔 ?? ''),
    ...(rec.config ? { 主脑: rec.config.主脑, 能换成: allowedBrains(rec.config).filter((brain) => brain !== rec.config?.主脑), 工作目录: rec.config.工作目录 } : {}),
    我是谁: redact(rec.whoami),
    方法: files.filter((f) => f.startsWith('方法/') && path.basename(f) !== '.keep'),
    设置原文: settings.filter(Boolean).join('\n\n'),
    问题: problems.map(redact),
    凭据: fp.凭据
  }
}

/** 总管桌面上的草稿（隐藏的、不是文件夹的不列；链接的列出来但标问题）。读不出草稿文件夹时另说，不当成「草稿全没了」。 */
export function scanDrafts(place: Place, template?: string): { 草稿: DraftSummary[]; 读不出?: string } {
  const base = draftsDir(place.root)
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(base, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { 草稿: [] }
    return { 草稿: [], 读不出: (err as Error).message }
  }
  const out: DraftSummary[] = []
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, 'zh'))) {
    if (e.name.startsWith('.')) continue
    if (e.isSymbolicLink()) {
      out.push({ id: e.name, 名字: e.name, 头衔: '', 我是谁: '', 方法: [], 设置原文: '', 问题: ['草稿文件夹是一个链接，为安全起见不收'], 凭据: '' })
      continue
    }
    if (!e.isDirectory()) continue
    // 一份读不出来不连累别的
    try {
      out.push(summarizeDraft(place, e.name, path.join(base, e.name), template))
    } catch (err) {
      out.push({ id: e.name, 名字: e.name, 头衔: '', 我是谁: '', 方法: [], 设置原文: '', 问题: [`读不出来：${(err as Error).message}`], 凭据: '' })
    }
  }
  return { 草稿: out }
}

/** 总管桌面上的草稿（隐藏的、不是文件夹的不列；链接的列出来但标问题）。 */
export function listDrafts(place: Place, template?: string): DraftSummary[] {
  return scanDrafts(place, template).草稿
}

/** 只给老板看的一句大白话：检查没过的地方翻译成不写代码的人也看得懂的一句（同类只留一次）。 */
export function plainProblems(problems: string[]): string {
  const out: string[] = []
  const add = (text: string) => {
    if (!out.includes(text)) out.push(text)
  }
  for (const p of problems) {
    if (/总管还在改/.test(p)) add('总管还没改完')
    else if (/工作目录.*不存在/.test(p)) add('干活用的文件夹还没建')
    else if (/工作目录.*是一个文件/.test(p)) add('干活用的文件夹指向了一个文件')
    else if (/工作目录.*(在员工文件夹|草稿或 Crewdeck 状态|把 Crewdeck 的数据也包)/.test(p)) add('干活用的文件夹放错了地方')
    else if (/工作目录「[^」]*」写法不对/.test(p)) add('干活用的文件夹写法不对')
    else if (/缺「工作目录」/.test(p)) add('没写干活用的文件夹')
    else if (/「要装的软件」/.test(p)) add('要装的软件清单没写对（每项要有名字和安装路径）')
    else if (/已经有一个文件夹叫|名字「[^」]*」和已有的员工重了/.test(p)) add('名字和已有的员工重了')
    else if (/员工\.json 还是空白模板|我是谁\.md 还是空白模板/.test(p)) add('草稿还是空白模板，没写完')
    else if (/记忆\/MEMORY\.md|记忆里有东西/.test(p)) add('新员工的旧记忆没清空')
    else if (/对话里有东西/.test(p)) add('新员工的旧对话没清空')
    else if (/交接里有东西/.test(p)) add('新员工的旧交接没清空')
    else if (/工作记录里有东西/.test(p)) add('新员工的旧工作记录没清空')
    else if (/草稿里有链接|草稿文件夹是一个链接|硬链接/.test(p)) add('草稿里有链接')
    else if (/ZCode/.test(p)) add('写了一个已经不用的大脑')
    else if (/员工\.json 读不出来/.test(p)) add('员工设置文件写坏了')
    else if (/缺「格式」|「格式」/.test(p)) add('设置格式不对')
    else if (/缺「名字」/.test(p)) add('没写名字')
    else if (/缺「主脑」|「主脑」/.test(p)) add('没写用哪个大脑')
    else if (/「能换成」/.test(p)) add('可选大脑写得不对')
    else if (/文件夹名不对/.test(p)) add('员工文件夹名不对')
    else if (/应该是一个文件夹/.test(p)) add('新员工的几个文件夹没建全')
    else if (/读不出来/.test(p)) add('草稿有文件读不出来')
    else add(p.length > 46 ? `${p.slice(0, 44)}…` : p)
  }
  return out.join('；')
}

/** 入职：你看的那一版没变、没查出问题，就挪进员工名册（同一块盘上改名，一步到位），照你看过的这版算过目。 */
export function hire(place: Place, id: string, 凭据: unknown, template?: string): void {
  if (typeof 凭据 !== 'string' || !凭据) throw new Error('缺凭据，请重新看一遍')
  if (!isSafeId(id)) throw new Error('草稿文件夹名不对')
  const dir = path.join(draftsDir(place.root), id)
  let st: fs.Stats
  try {
    st = fs.lstatSync(dir)
  } catch {
    throw new Error(`总管那里没有「${id}」了`)
  }
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('草稿文件夹是一个链接，为安全起见不收')
  const d = summarizeDraft(place, id, dir, template)
  if (d.凭据 !== 凭据) throw new Error('你看过之后总管又改了它，请重新看一遍')
  if (d.问题.length) throw new Error(`还有问题，先让总管改好：${d.问题.join('；')}`)
  const target = path.join(rootDirs(place.root).employees, id)
  fs.mkdirSync(rootDirs(place.root).employees, { recursive: true })
  if (fs.existsSync(target)) throw new Error(`已经有一个文件夹叫「${id}」的员工了`)
  fs.renameSync(dir, target)
  // 这个文件夹名以前有过员工（移走了）：它留下的会话、大脑、过目记录这些不能接到新员工身上
  forgetOldState(place.state, target)
  // 挪的那一下草稿又被改了：不算你看过的这一版，留给你过目（旧的过目记录上面已经清掉）
  if (fingerprint(target).凭据 !== 凭据) throw new Error('入职了，但挪的时候它又被改过：这一版要你看一眼才能用')
  try {
    acceptGuard(place, id) // 你刚看过、凭据对得上的这一版
    noticeEmployee(place.state, target, false) // 在这台机器上新招的：不算搬来的
  } catch (err) {
    // 记不下过目：挪回草稿，什么都不变
    try {
      fs.renameSync(target, dir)
    } catch {
      // 挪不回去：留在名册里，下次打开会让你过目
    }
    throw err
  }
}

/** 状态里按员工文件夹记的东西（会话、当前大脑、半截记录、搬来的标记），都按文件夹真实路径算编号：同名的旧员工留下的清掉。 */
function forgetOldState(state: string, dir: string): void {
  clearSession(state, dir)
  clearMoved(state, dir)
  let real = dir
  try {
    real = fs.realpathSync(dir)
  } catch {
    real = dir
  }
  const key = crypto.createHash('sha256').update(real).digest('hex').slice(0, 32)
  for (const sub of ['当前大脑', '半截', '未记下的回答', '确认过']) fs.rmSync(path.join(state, sub, `${key}.json`), { force: true })
}
