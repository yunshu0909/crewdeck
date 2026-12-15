import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { linkKind } from '../shared/markdown'
import type { TextResult } from '../shared/types'

/** 对话里的「打开」和「在访达中显示」共用同一份路径核对。 */
export function resolveOpenLink(href: unknown): { 种类: '网页' | '本机'; 目标: string } | undefined {
  if (typeof href !== 'string' || href.length > 4000) return
  const k = linkKind(href)
  if (k.种类 === '网页') return { 种类: '网页', 目标: k.url }
  if (k.种类 !== '本机') return
  const file = path.resolve(k.路径.startsWith('~/') ? path.join(os.homedir(), k.路径.slice(2)) : k.路径)
  // 文件名本身可以带行号，先找原名，再试去掉 :12、:12:3 或 #L12。
  if (fs.existsSync(file)) return { 种类: '本机', 目标: file }
  const bare = file.replace(/(#L\d+(-L?\d+)?|:\d+(:\d+)?)$/, '')
  if (bare !== file && fs.existsSync(bare)) return { 种类: '本机', 目标: bare }
}

// 员工交来的本机网页（Shipwright 的验收页这类）：点开交给系统默认程序，和双击文件一样。
// 这里只认普通的 .html 文件（不是链接、不是文件夹），并算这一版的指纹。

export function isViewable(file: string): boolean {
  if (!/\.html$/i.test(file)) return false
  try {
    const st = fs.lstatSync(file)
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

/** 这一版的指纹（内容的前 8 位）和修改时间：对话里记下你看的是哪一版。 */
export function versionOf(file: string): { 指纹: string; 改于: string } | undefined {
  try {
    const buf = fs.readFileSync(file)
    const st = fs.statSync(file)
    return { 指纹: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8), 改于: st.mtime.toISOString() }
  } catch {
    return undefined
  }
}

// ——— 文件卡：在窗口右边看员工交付的文本文件（md / txt / json / log），只读 ———

const TEXT_EXT = /\.(md|markdown|txt|json|log)$/i
export const MAX_TEXT = 2 * 1024 * 1024

/** 能进文件卡：普通文件（不是链接、不是文件夹）、扩展名在名单里、不超过 2MB。 */
export function isReadableText(file: string): boolean {
  if (!TEXT_EXT.test(file)) return false
  try {
    const st = fs.lstatSync(file)
    return st.isFile() && !st.isSymbolicLink() && st.size <= MAX_TEXT
  } catch {
    return false
  }
}

const DENY_DIRS = ['.codex', '.claude', '.ssh', '.aws', '.gnupg', '.config/gh', '.shipwright-dsh']
// 只挡名字明确是登录信息的：auth.json、.env、credentials、secrets、.netrc（不再按「名字里带 token」一刀切，设计稿里的 design-tokens.json 要能看）
const DENY_NAME = /(^|\/)(\.env(\.[^/]*)?|auth\.json|\.?credentials?(\.[^/]*)?|[^/]*[._-]credentials?\.[^/]*|\.?secrets?(\.[^/]*)?|\.netrc|(?:[^/]*[._-])?token\.[^/]*)$/i
/** 登录令牌、钥匙这一类：壳不读（项目红线），文件卡也不显示。自定义的 Claude / Codex 配置目录也算。 */
export function isSecretPath(file: string, home = os.homedir()): boolean {
  if (DENY_NAME.test(file)) return true
  const roots = [home]
  try {
    roots.push(fs.realpathSync(home)) // 家目录自己是链接时，真路径也要认
  } catch {
    // 家目录不存在：只按原样比
  }
  const dirs: string[] = []
  for (const r of roots) for (const d of DENY_DIRS) dirs.push(path.join(r, d))
  for (const raw of [process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME, process.env.CREWDECK_DSH_HOME]) {
    const v = raw?.trim() // Crewdeck 自己认配置目录时也去掉首尾空白
    if (!v) continue
    dirs.push(path.resolve(v))
    try {
      dirs.push(fs.realpathSync(v))
    } catch {
      // 不存在的目录没东西可挡
    }
  }
  return dirs.some((d) => file === d || file.startsWith(d + path.sep))
}

export const NOT_THERE = '文件已不在'
const TOO_BIG = '这份文件超过 2 MB，卡里不显示；可以在访达里打开它'

/** 把 json 只调整空白（缩进），数字、重复的字段、写法一字不改；写坏了的返回 undefined。 */
export function indentJson(text: string): string | undefined {
  try {
    JSON.parse(text)
  } catch {
    return undefined
  }
  let out = ''
  let depth = 0
  const pad = () => '\n' + '  '.repeat(depth)
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (depth > 100) return undefined // 太深的原样给（缩进会把内容放大成天文数字）
    if (c === '"') {
      let j = i + 1
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      out += text.slice(i, j + 1)
      i = j
    } else if (c === '{' || c === '[') {
      const m = /^\s*/.exec(text.slice(i + 1))![0].length
      const close = text[i + 1 + m]
      if (close === (c === '{' ? '}' : ']')) {
        out += c + close
        i += 1 + m
      } else {
        depth++
        out += c + pad()
      }
    } else if (c === '}' || c === ']') {
      depth--
      out += pad() + c
    } else if (c === ',') out += ',' + pad()
    else if (c === ':') out += ': '
    else if (!/\s/.test(c)) out += c
  }
  return out
}

/** 读一份给文件卡看：json 缩进（写坏了原样给）；太大、读不了写一句原因；不是可读文本的原因固定，窗口据此回落到原来的打开方式。 */
export function readTextFile(file: string, home = os.homedir()): TextResult {
  const no = (原因: string): TextResult => ({ ok: false, 原因, 路径: file })
  if (!TEXT_EXT.test(file)) return no('不是可读文本')
  let fd: number | undefined
  try {
    let st: fs.Stats
    try {
      st = fs.lstatSync(file)
    } catch {
      return no('不是可读文本') // 没有这个文件
    }
    if (!st.isFile() || st.isSymbolicLink()) return no('不是可读文本')
    const real = fs.realpathSync(file) // 路径里有链接的文件夹：以真正读到的那份为准再核对
    if (isSecretPath(file, home) || isSecretPath(real, home)) return no('这是登录或钥匙相关的文件，Crewdeck 不在卡里显示')
    if (!TEXT_EXT.test(real)) return no('不是可读文本')
    fd = fs.openSync(real, 'r')
    // 一直读到文件尾，读完看一眼大小和修改时间有没有变（读的时候还在长的日志）：变了就重读，最多三遍；
    // 正文、指纹、改于都来自同一遍
    let buf = Buffer.alloc(MAX_TEXT + 1)
    let n = 0
    let st1: fs.Stats
    for (let round = 0; ; round++) {
      const st0 = fs.fstatSync(fd)
      if (!st0.isFile()) return no('不是可读文本')
      if (st0.size > MAX_TEXT) return no(TOO_BIG)
      buf = Buffer.alloc(MAX_TEXT + 1)
      n = 0
      while (n < buf.length) {
        const got = fs.readSync(fd, buf, n, buf.length - n, n)
        if (got <= 0) break
        n += got
      }
      if (n > MAX_TEXT) return no(TOO_BIG)
      st1 = fs.fstatSync(fd)
      if ((st1.mtimeMs === st0.mtimeMs && st1.size === st0.size) || round >= 2) break
    }
    const bytes = buf.subarray(0, n)
    let text = bytes.toString('utf8')
    const ext = file.match(TEXT_EXT)![1]!.toLowerCase()
    const kind = ext === 'json' ? 'json' : ext === 'txt' || ext === 'log' ? 'txt' : 'md'
    if (kind === 'json') text = indentJson(text) ?? text
    return { ok: true, path: file, name: path.basename(file), kind, text, 指纹: crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8), 改于: st1.mtime.toISOString() }
  } catch {
    return no('这份文件现在读不了（可能被挪走或改了权限）')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/**
 * 链接指到本机哪个文件：file://、绝对路径、~/ 照原来的；相对路径（x.md、./x.md、../x.md#小节）按当前这份所在的文件夹算。
 * 网页、邮件、只有 #小节、没给当前文件的相对路径都不算（undefined）。带行号后缀的，文件本身不叫这个名字时去掉行号再找。
 */
export function resolveTextHref(href: string, from: string | undefined, home: string, mustExist = true, exact = false): string | undefined {
  const h = href.trim()
  if (!h || h.startsWith('#') || (/^[a-z][a-z0-9+.-]*:/i.test(h) && !/^file:\/\//i.test(h))) return undefined
  const dec = (x: string) => {
    try {
      return decodeURIComponent(x)
    } catch {
      return x // 不是转码的原样用
    }
  }
  // 文件名里本身可能带 #（report.md#2.md，或写成 %23）：先按带 #小节 的整个名字找，再按去掉第一个 # 之后的找
  const beforeHash = (x: string) => x.replace(/#(?!L\d).*$/, '')
  let cands: string[]
  if (exact) {
    // 刷新、返回用的是上次已经解析好的绝对路径：只认这一个，不再当链接猜
    if (!h.startsWith('/')) return undefined
    cands = [h]
  } else if (/^file:\/\//i.test(h)) {
    try {
      const u = new URL(h)
      if (u.hostname && u.hostname !== 'localhost') return undefined
      cands = [dec(u.pathname) + dec(u.hash), dec(u.pathname)]
    } catch {
      return undefined
    }
  } else if (h.startsWith('/')) cands = [h, beforeHash(h)]
  else if (h.startsWith('~/')) cands = [path.join(home, h.slice(2)), path.join(home, beforeHash(h.slice(2)))]
  else {
    if (!from) return undefined
    const dir = path.dirname(from)
    cands = [path.resolve(dir, dec(h)), path.resolve(dir, dec(beforeHash(h)))]
  }
  const all = [...new Set(cands.map((x) => path.resolve(x)))]
  const withLine = exact ? all : all.flatMap((x) => [x, x.replace(/(#L\d+(-L?\d+)?|:\d+(:\d+)?)$/, '')])
  for (const c of withLine) if (fs.existsSync(c)) return c
  return mustExist ? undefined : withLine.at(-1)
}
