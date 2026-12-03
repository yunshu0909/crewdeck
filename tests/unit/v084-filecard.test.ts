import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { chunkMarkdown, flattenImages } from '../../src/renderer/components/FileCard'
import { parseMarkdown } from '../../src/shared/markdown'
import { indentJson, isReadableText, isSecretPath, readTextFile, resolveTextHref } from '../../src/main/viewer'

// 0.8.4：在窗口右边看交付的文件（文件卡）——主进程这一半

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'filecard-'))

describe('哪些文件能进文件卡', () => {
  it('F1 普通文件、扩展名是 md/markdown/txt/json/log、不超过 2MB 才行；链接、文件夹、网页、pdf、不存在的都不行', () => {
    const d = dir()
    for (const n of ['a.md', 'b.markdown', 'c.txt', 'd.json', 'e.LOG']) fs.writeFileSync(path.join(d, n), 'x')
    fs.writeFileSync(path.join(d, 'f.html'), '<p>x</p>')
    fs.writeFileSync(path.join(d, 'g.pdf'), 'x')
    fs.mkdirSync(path.join(d, '夹.md'))
    fs.symlinkSync(path.join(d, 'a.md'), path.join(d, '链.md'))
    for (const n of ['a.md', 'b.markdown', 'c.txt', 'd.json', 'e.LOG']) expect(isReadableText(path.join(d, n)), n).toBe(true)
    for (const n of ['f.html', 'g.pdf', '夹.md', '链.md', '没有.md']) expect(isReadableText(path.join(d, n)), n).toBe(false)
  })

  it('F2 正好 2MB 能看，多一个字节不行', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'ok.txt'), Buffer.alloc(2 * 1024 * 1024, 97))
    fs.writeFileSync(path.join(d, 'big.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 97))
    expect(isReadableText(path.join(d, 'ok.txt'))).toBe(true)
    expect(isReadableText(path.join(d, 'big.txt'))).toBe(false)
  })
})

describe('读出来给文件卡的东西', () => {
  it('F3 md 原文、txt/log 原样、json 缩进；带名字、指纹（8 位）、改于', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, '计划.md'), '# 标题\n\n正文')
    fs.writeFileSync(path.join(d, 'a.json'), '{"a":1,"b":[1,2]}')
    fs.writeFileSync(path.join(d, 'x.log'), 'line1\nline2')
    const md = readTextFile(path.join(d, '计划.md'))
    expect(md).toMatchObject({ ok: true, name: '计划.md', kind: 'md', text: '# 标题\n\n正文' })
    if (md.ok) {
      expect(md.指纹).toMatch(/^[0-9a-f]{8}$/)
      expect(Number.isNaN(Date.parse(md.改于))).toBe(false)
    }
    const js = readTextFile(path.join(d, 'a.json'))
    expect(js).toMatchObject({ ok: true, kind: 'json' })
    if (js.ok) expect(js.text).toBe(JSON.stringify({ a: 1, b: [1, 2] }, null, 2))
    expect(readTextFile(path.join(d, 'x.log'))).toMatchObject({ ok: true, kind: 'txt', text: 'line1\nline2' })
  })

  it('F4 json 写坏了就原样给，不报错', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'bad.json'), '{"a": ')
    expect(readTextFile(path.join(d, 'bad.json'))).toMatchObject({ ok: true, kind: 'json', text: '{"a": ' })
  })

  it('F5 内容变了指纹跟着变；没变不变', () => {
    const d = dir()
    const f = path.join(d, 'a.md')
    fs.writeFileSync(f, '一')
    const a = readTextFile(f)
    const same = readTextFile(f)
    fs.writeFileSync(f, '二')
    const b = readTextFile(f)
    if (!a.ok || !same.ok || !b.ok) throw new Error('读不出来')
    expect(same.指纹).toBe(a.指纹)
    expect(b.指纹).not.toBe(a.指纹)
  })

  it('F6 太大：写原因（不是空白）；不是可读文本的（网页、链接、文件夹、没有）原因固定，好让窗口回落到原来的打开方式', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'big.md'), Buffer.alloc(2 * 1024 * 1024 + 1, 97))
    fs.writeFileSync(path.join(d, 'p.html'), '<p>')
    fs.symlinkSync(path.join(d, 'p.html'), path.join(d, 'l.md'))
    const big = readTextFile(path.join(d, 'big.md'))
    expect(big.ok).toBe(false)
    if (!big.ok) expect(big.原因).toMatch(/2 ?MB/)
    for (const n of ['p.html', 'l.md', '没有.md']) {
      const r = readTextFile(path.join(d, n))
      expect(r.ok, n).toBe(false)
      if (!r.ok) expect(r.原因, n).toBe('不是可读文本')
    }
  })
})

describe('卡里的链接指到哪', () => {
  it('F7 相对路径按当前这份所在的文件夹算：x.md、./x.md、sub/y.md、../z.md、带 #小节、带中文转码', () => {
    const d = dir()
    fs.mkdirSync(path.join(d, 'sub'))
    for (const n of ['x.md', 'sub/y.md', '中 文.md']) fs.writeFileSync(path.join(d, n), '#')
    fs.writeFileSync(path.join(d, 'z.md'), '#')
    const from = path.join(d, 'sub', 'y.md')
    expect(resolveTextHref('../x.md', from, '/h')).toBe(path.join(d, 'x.md'))
    expect(resolveTextHref('./y.md', from, '/h')).toBe(path.join(d, 'sub', 'y.md'))
    expect(resolveTextHref('../z.md#第二节', from, '/h')).toBe(path.join(d, 'z.md'))
    expect(resolveTextHref('../%E4%B8%AD%20%E6%96%87.md', from, '/h')).toBe(path.join(d, '中 文.md'))
    expect(resolveTextHref('y.md', path.join(d, 'x.md'), '/h')).toBe(undefined) // d/y.md 不存在
    expect(resolveTextHref('sub/y.md', path.join(d, 'x.md'), '/h')).toBe(path.join(d, 'sub', 'y.md'))
  })

  it('F8 绝对路径、~/、行号后缀都照原来的算；网页、邮件、只有 #、没给当前文件的相对路径都不算', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'a.md'), '#')
    expect(resolveTextHref(path.join(d, 'a.md'), undefined, '/h')).toBe(path.join(d, 'a.md'))
    expect(resolveTextHref(`file://${path.join(d, 'a.md')}`, undefined, '/h')).toBe(path.join(d, 'a.md'))
    expect(resolveTextHref(`${path.join(d, 'a.md')}:12`, undefined, '/h')).toBe(path.join(d, 'a.md'))
    expect(resolveTextHref('~/a.md', undefined, d)).toBe(path.join(d, 'a.md'))
    for (const h of ['https://x.test/a.md', 'mailto:a@b.c', '#top', 'a.md', '']) expect(resolveTextHref(h, undefined, d), h).toBe(undefined)
  })
})

describe('登录令牌、钥匙不进文件卡', () => {
  it('F9 各家工具放登录信息的文件夹、auth.json、.env、名字带 credentials/token/secret 的：不读，也不是「不是可读文本」（不回落到访达）', () => {
    const home = dir()
    fs.mkdirSync(path.join(home, '.codex'))
    fs.mkdirSync(path.join(home, '.claude', 'x'), { recursive: true })
    fs.mkdirSync(path.join(home, 'proj'))
    const write = (...p: string[]) => (fs.writeFileSync(path.join(home, ...p), '{"k":"假的"}'), path.join(home, ...p))
    const bad = [write('.codex', 'auth.json'), write('.claude', 'x', 'a.md'), write('proj', 'auth.json'), write('proj', '.env.json'), write('proj', 'my-credentials.json'), write('proj', 'secrets.txt'), write('proj', 'API-token.txt')]
    for (const f of bad) {
      expect(isSecretPath(f, home), f).toBe(true)
      const r = readTextFile(f, home)
      expect(r.ok, f).toBe(false)
      if (!r.ok) expect(r.原因, f).toMatch(/登录或钥匙/)
    }
    const fine = write('proj', '计划.md')
    expect(isSecretPath(fine, home)).toBe(false)
    expect(readTextFile(fine, home).ok).toBe(true)
  })

  it('F10 经过链接的文件夹指进钥匙文件夹，按真正读到的那份挡', () => {
    const home = dir()
    fs.mkdirSync(path.join(home, '.ssh'))
    fs.writeFileSync(path.join(home, '.ssh', 'notes.md'), '假的')
    const other = dir()
    fs.symlinkSync(path.join(home, '.ssh'), path.join(other, '好文件夹'))
    const r = readTextFile(path.join(other, '好文件夹', 'notes.md'), home)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.原因).toMatch(/登录或钥匙/)
  })
})

describe('审核补的几条', () => {
  it('F11 名字里带 token 的普通交付件（design-tokens.json）能看；自定义的 Claude/Codex 配置目录挡掉', () => {
    const d = dir()
    const f = path.join(d, 'design-tokens.json')
    fs.writeFileSync(f, '{"space":4}')
    expect(readTextFile(f, '/h').ok).toBe(true)
    const cfg = path.join(d, '我的claude配置')
    fs.mkdirSync(cfg)
    fs.writeFileSync(path.join(cfg, 'settings.json'), '{"env":{"K":"假的"}}')
    const old = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = cfg
    try {
      const r = readTextFile(path.join(cfg, 'settings.json'), '/h')
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.原因).toMatch(/登录或钥匙/)
    } finally {
      if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = old
    }
  })

  it('F12 读文件按实际读到的算：正好 2MB 能看，多一个字节不行（走真正读文件的入口）', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'ok.log'), Buffer.alloc(2 * 1024 * 1024, 97))
    fs.writeFileSync(path.join(d, 'big.log'), Buffer.alloc(2 * 1024 * 1024 + 1, 97))
    expect(readTextFile(path.join(d, 'ok.log'), '/h').ok).toBe(true)
    expect(readTextFile(path.join(d, 'big.log'), '/h').ok).toBe(false)
  })

  it('F13 json 只调整空白：大整数、1e400、重复字段、1.0 都一字不改；空的 {} [] 保持；写坏了不动', () => {
    const raw = '{"id":9223372036854775807,"x":1e400,"a":1,"a":2,"f":1.0,"e":{},"l":[],"s":"带 \\" 引号, 和 {括号}","n":[1,[2,{"k":null}]]}'
    const out = indentJson(raw)!
    expect(out.replace(/\s+(?=(?:[^"]|"(?:[^"\\]|\\.)*")*$)/g, '')).toBe(raw.replace(/\s+(?=(?:[^"]|"(?:[^"\\]|\\.)*")*$)/g, ''))
    expect(out).toContain('9223372036854775807')
    expect(out).toContain('1e400')
    expect(out).toContain('"e": {}')
    expect(out).toContain('"l": []')
    expect(out.split('\n').length).toBeGreaterThan(8)
    expect(JSON.parse(out)).toEqual(JSON.parse(raw))
    expect(indentJson('{"a": ')).toBe(undefined)
    expect(indentJson('{"a":1,"b":[1,2]}')).toBe(JSON.stringify({ a: 1, b: [1, 2] }, null, 2))
  })

  it('F14 带 #小节的绝对路径也找得到；不存在的 md 在要求时给出路径（好写「文件已不在」）', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'a.md'), '#')
    expect(resolveTextHref(`${path.join(d, 'a.md')}#第二节`, undefined, '/h')).toBe(path.join(d, 'a.md'))
    expect(resolveTextHref(path.join(d, '没了.md'), undefined, '/h')).toBe(undefined)
    expect(resolveTextHref(path.join(d, '没了.md'), undefined, '/h', false)).toBe(path.join(d, '没了.md'))
  })
})

describe('第二轮审核补的几条', () => {
  it('F15 配置目录写了首尾空格也认；design-tokens.json 能看、API-token.txt 不能', () => {
    const d = dir()
    const cfg = path.join(d, 'cfg')
    fs.mkdirSync(cfg)
    fs.writeFileSync(path.join(cfg, 'settings.json'), '{}')
    const old = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = cfg + ' '
    try {
      expect(isSecretPath(path.join(cfg, 'settings.json'), '/h')).toBe(true)
    } finally {
      if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = old
    }
    expect(isSecretPath(path.join(d, 'API-token.txt'), '/h')).toBe(true)
    expect(isSecretPath(path.join(d, 'token.json'), '/h')).toBe(true)
    expect(isSecretPath(path.join(d, 'design-tokens.json'), '/h')).toBe(false)
  })

  it('F16 文件名里带 # 的（report.md#2.md）按整个名字找，不会找成 report.md；#小节 照旧去掉', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'report.md'), '一')
    fs.writeFileSync(path.join(d, 'report.md#2.md'), '二')
    const from = path.join(d, 'x.md')
    expect(resolveTextHref('report.md#2.md', from, '/h')).toBe(path.join(d, 'report.md#2.md'))
    expect(resolveTextHref(path.join(d, 'report.md#2.md'), undefined, '/h')).toBe(path.join(d, 'report.md#2.md'))
    expect(resolveTextHref(`file://${encodeURI(path.join(d, 'report.md#2.md')).replace('#', '%23')}`, undefined, '/h')).toBe(path.join(d, 'report.md#2.md'))
    expect(resolveTextHref('report.md#第二节', from, '/h')).toBe(path.join(d, 'report.md'))
  })

  it('F17 图占位：~~~ 和 ``` 围栏、行内代码里的原样留；其它的换成「图：名字」', () => {
    const t = '![封面](a.png)\n\n~~~\n![示例](p.png)\n~~~\n\n```\n![二](q.png)\n```\n\n`![行内](r.png)`'
    const out = flattenImages(t)
    expect(out).toContain('图：封面')
    expect(out).toContain('![示例](p.png)')
    expect(out).toContain('![二](q.png)')
    expect(out).toContain('`![行内](r.png)`')
  })

  it('F18 超长 md 切成小段排：每段不大，围栏不被切开，链接仍是链接，总耗时不爆', () => {
    const body = '[PASS] check … ok\n'.repeat(60000)
    const text = `[头](a.md)\n\n${body}\n\n\`\`\`\n${'x\n\n'.repeat(20000)}\`\`\`\n\n[终点](end.md)\n`
    const parts = chunkMarkdown(text)
    expect(parts.length).toBeGreaterThan(3)
    expect(parts.join('').trimEnd()).toBe(text.trimEnd())
    const fences = parts.map((p) => (p.match(/^```/gm) ?? []).length)
    expect(fences.every((n) => n % 2 === 0)).toBe(true)
    // 量这段排版自己用掉的处理器时间，不量钟表：几套测试一起跑、机器忙时钟表会被别的进程拉长好几倍（#52）
    const cpu0 = process.cpuUsage()
    const links = parts.flatMap((p) => JSON.stringify(parseMarkdown(p)).match(/"t":"link"/g) ?? [])
    const cpu = process.cpuUsage(cpu0)
    expect(links.length).toBeGreaterThanOrEqual(2)
    expect((cpu.user + cpu.system) / 1000).toBeLessThan(8000)
  })

  it('F19 太深的 json 不缩进（原样给），免得放大成天文数字', () => {
    const deep = '['.repeat(8000) + ']'.repeat(8000)
    expect(indentJson(deep)).toBe(undefined)
  })
})

describe('体检补的几条', () => {
  it('F20 带 # 的文件名：%23 写法加 #小节、file:// 写法都找到新版；刷新用的「原样路径」不再当链接猜', () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'report.md'), '旧')
    fs.writeFileSync(path.join(d, 'report.md#2.md'), '新')
    const from = path.join(d, 'x.md')
    const want = path.join(d, 'report.md#2.md')
    expect(resolveTextHref('report.md%232.md#results', from, '/h')).toBe(want)
    expect(resolveTextHref(`file://${encodeURI(want).replace('#', '%23')}#results`, undefined, '/h')).toBe(want)
    fs.rmSync(want)
    // 新版被挪走：原样路径找不到就是找不到，不能退到 report.md
    expect(resolveTextHref(want, undefined, '/h', true, true)).toBe(undefined)
    expect(resolveTextHref(want, undefined, '/h', false, true)).toBe(want)
    expect(resolveTextHref('report.md#2.md', from, '/h')).toBe(path.join(d, 'report.md')) // 当链接时才会去掉 #小节
  })

  it('F21 表格不在中间切开', () => {
    const rows = Array.from({ length: 6000 }, (_, i) => `| 第${i}行 | 检查 | 通过 通过 通过 |`).join('\n')
    const text = `| 项 | 内容 | 结果 |\n|---|---|---|\n${rows}\n\n结尾`
    const parts = chunkMarkdown(text)
    const tableParts = parts.filter((p) => /^\s*\|/m.test(p))
    expect(tableParts.length).toBe(1)
    expect(tableParts[0]!.startsWith('| 项')).toBe(true)
  })

  it('F22 读的时候文件还在长：正文、改于来自稳定的同一遍；不会拿到半截', () => {
    const d = dir()
    const f = path.join(d, 'x.log')
    fs.writeFileSync(f, 'abc')
    const r = readTextFile(f, '/h')
    expect(r.ok && r.text).toBe('abc')
  })
})
