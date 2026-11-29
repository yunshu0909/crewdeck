import { describe, expect, it } from 'vitest'
import { linkKind, parseInline, parseMarkdown } from '../../src/shared/markdown'

describe('Markdown 排版', () => {
  it('M1 段落、标题、列表、引用、代码块；行内加粗、斜体、代码、链接、裸网址', () => {
    const b = parseMarkdown(
      [
        '有进展。**DeskcommCRM 又合并了 5 个 PR**。[你的 fork](https://github.com/x/y)',
        '',
        '## 今天',
        '- **甲**：已合并',
        '- 乙 `code` 看 https://a.test/b',
        '',
        '1. 第一',
        '2. 第二',
        '',
        '> 引用一句',
        '',
        '```sh',
        'rm -rf build',
        '```'
      ].join('\n')
    )
    expect(b.map((x) => x.t)).toEqual(['p', 'h', 'ul', 'ol', 'quote', 'pre'])
    expect(b[0]).toEqual({
      t: 'p',
      c: [
        { t: 'text', v: '有进展。' },
        { t: 'b', c: [{ t: 'text', v: 'DeskcommCRM 又合并了 5 个 PR' }] },
        { t: 'text', v: '。' },
        { t: 'link', href: 'https://github.com/x/y', c: [{ t: 'text', v: '你的 fork' }] }
      ]
    })
    expect(b[1]).toEqual({ t: 'h', level: 2, c: [{ t: 'text', v: '今天' }] })
    const ul = b[2] as { items: Array<{ c: unknown[] }> }
    expect(ul.items).toHaveLength(2)
    expect(ul.items[1]!.c).toEqual([
      { t: 'text', v: '乙 ' },
      { t: 'code', v: 'code' },
      { t: 'text', v: ' 看 ' },
      { t: 'link', href: 'https://a.test/b', c: [{ t: 'text', v: 'https://a.test/b' }] }
    ])
    expect(b[3]).toMatchObject({ t: 'ol', start: 1 })
    expect(b[5]).toEqual({ t: 'pre', v: 'rm -rf build' })
    expect(parseInline('*斜* 和 _斜_')).toEqual([{ t: 'i', c: [{ t: 'text', v: '斜' }] }, { t: 'text', v: ' 和 ' }, { t: 'i', c: [{ t: 'text', v: '斜' }] }])
  })

  it('M1b 网页代码只当文字；没配对的星号照原样', () => {
    const b = parseMarkdown('<img src=x onerror=alert(1)> <script>x</script> 2 * 3 = 6')
    expect(b).toEqual([{ t: 'p', c: [{ t: 'text', v: '<img src=x onerror=alert(1)> <script>x</script> 2 * 3 = 6' }] }])
    // 单词中间的下划线原样留着
    expect(parseInline('window.__pwned=1 和 snake_case_name 和 a.__b')).toEqual([{ t: 'text', v: 'window.__pwned=1 和 snake_case_name 和 a.__b' }])
    expect(parseInline('__粗__')).toEqual([{ t: 'b', c: [{ t: 'text', v: '粗' }] }])
  })

  it('M2 链接种类：网页走浏览器；本机文件在访达里定位；别的不理', () => {
    expect(linkKind('https://github.com/x')).toEqual({ 种类: '网页', url: 'https://github.com/x' })
    expect(linkKind('http://a.test')).toEqual({ 种类: '网页', url: 'http://a.test' })
    expect(linkKind('/Users/me/.github-steward/记录/日报/2026-11-28.md')).toEqual({ 种类: '本机', 路径: '/Users/me/.github-steward/记录/日报/2026-11-28.md' })
    expect(linkKind('file:///Users/me/a%20b.md')).toEqual({ 种类: '本机', 路径: '/Users/me/a b.md' })
    expect(linkKind('~/x.md')).toMatchObject({ 种类: '本机' })
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'mailto:a@b.c', 'vscode://x', 'relative/x.md', ''])
      expect(linkKind(bad)).toEqual({ 种类: '不理' })
  })

  it('M3 首审补的：链接文字是网址只出一个链接；括号配对的网址；带空格的地址；分层列表；标题里的 C#', () => {
    expect(parseInline('[https://a.test/x](https://a.test/x)')).toEqual([{ t: 'link', href: 'https://a.test/x', c: [{ t: 'text', v: 'https://a.test/x' }] }])
    expect(parseInline('看 https://zh.wikipedia.org/wiki/X_(Y)。')).toEqual([
      { t: 'text', v: '看 ' },
      { t: 'link', href: 'https://zh.wikipedia.org/wiki/X_(Y)', c: [{ t: 'text', v: 'https://zh.wikipedia.org/wiki/X_(Y)' }] },
      { t: 'text', v: '。' }
    ])
    expect(parseInline('（见 https://a.test/b）')).toEqual([{ t: 'text', v: '（见 ' }, { t: 'link', href: 'https://a.test/b', c: [{ t: 'text', v: 'https://a.test/b' }] }, { t: 'text', v: '）' }])
    expect(parseInline('[维基](https://zh.wikipedia.org/wiki/X_(Y))')).toEqual([{ t: 'link', href: 'https://zh.wikipedia.org/wiki/X_(Y)', c: [{ t: 'text', v: '维基' }] }])
    expect(parseInline('[日报](</Users/me/a b.md>)')).toEqual([{ t: 'link', href: '/Users/me/a b.md', c: [{ t: 'text', v: '日报' }] }])
    const nested = parseMarkdown(['- 甲', '  - 甲一', '  - 甲二', '- 乙', '  1. 乙一'].join('\n'))
    expect(nested).toEqual([
      {
        t: 'ul',
        items: [
          { c: [{ t: 'text', v: '甲' }], sub: [{ t: 'ul', items: [{ c: [{ t: 'text', v: '甲一' }] }, { c: [{ t: 'text', v: '甲二' }] }] }] },
          { c: [{ t: 'text', v: '乙' }], sub: [{ t: 'ol', start: 1, items: [{ c: [{ t: 'text', v: '乙一' }] }] }] }
        ]
      }
    ])
    expect(parseMarkdown('## 用 C#')).toEqual([{ t: 'h', level: 2, c: [{ t: 'text', v: '用 C#' }] }])
    expect(parseMarkdown('## 标题 ##')).toEqual([{ t: 'h', level: 2, c: [{ t: 'text', v: '标题' }] }])
    expect(linkKind('file://otherhost/Users/me/a.md')).toEqual({ 种类: '不理' })
    expect(linkKind('file://localhost/Users/me/a.md')).toEqual({ 种类: '本机', 路径: '/Users/me/a.md' })
  })

  it('M4 复查补的：中文里半角括号包着的网址；算式里的乘号；Tab 缩进的子列表', () => {
    expect(parseInline('详见(https://example.org/docs)下一段。')).toEqual([
      { t: 'text', v: '详见(' },
      { t: 'link', href: 'https://example.org/docs', c: [{ t: 'text', v: 'https://example.org/docs' }] },
      { t: 'text', v: ')下一段。' }
    ])
    expect(parseInline('https://a.test/x看这里')).toEqual([{ t: 'link', href: 'https://a.test/x', c: [{ t: 'text', v: 'https://a.test/x' }] }, { t: 'text', v: '看这里' }])
    expect(parseInline('2*3=6，4*5=20')).toEqual([{ t: 'text', v: '2*3=6，4*5=20' }])
    expect(parseInline('*斜*')).toEqual([{ t: 'i', c: [{ t: 'text', v: '斜' }] }])
    const tab = parseMarkdown(['1. 先验证', '\t- 检查日志', '2. 发报告'].join('\n'))
    expect(tab).toEqual([
      { t: 'ol', start: 1, items: [{ c: [{ t: 'text', v: '先验证' }], sub: [{ t: 'ul', items: [{ c: [{ t: 'text', v: '检查日志' }] }] }] }, { c: [{ t: 'text', v: '发报告' }] }] }
    ])
  })

  it('M5 体检补的：代码块里的 Tab 原样；列表项下面缩进的代码块；每步都写 1. 中间空一行', () => {
    expect(parseMarkdown('```make\nall:\n\techo hi\n```')).toEqual([{ t: 'pre', v: 'all:\n\techo hi' }])
    const steps = parseMarkdown(['1. 执行命令', '   ```sh', '   make test', '   ```', '2. 检查结果'].join('\n'))
    expect(steps).toEqual([
      { t: 'ol', start: 1, items: [{ c: [{ t: 'text', v: '执行命令' }], sub: [{ t: 'pre', v: 'make test' }] }, { c: [{ t: 'text', v: '检查结果' }] }] }
    ])
    const auto = parseMarkdown(['1. 第一步', '', '1. 第二步', '', '1. 第三步'].join('\n'))
    expect(auto).toHaveLength(1)
    expect(auto[0]).toMatchObject({ t: 'ol', start: 1 })
    expect((auto[0] as { items: unknown[] }).items).toHaveLength(3)
  })
})

describe('本机路径能点、表格', () => {
  const links = (xs: ReturnType<typeof parseInline>) => xs.filter((x) => x.t === 'link').map((x) => (x as { href: string }).href)
  it('L1 话里单独写的本机路径变成链接：冒号、空格、括号、引号后面；路径里有中文；句末标点不算进去', () => {
    expect(links(parseInline('验收页： /Users/me/任务/验收页.html'))).toEqual(['/Users/me/任务/验收页.html'])
    expect(links(parseInline('验收页：/Users/me/任务/验收页.html。'))).toEqual(['/Users/me/任务/验收页.html'])
    expect(links(parseInline('看（~/Documents/a/验收页.html）'))).toEqual(['~/Documents/a/验收页.html'])
    expect(links(parseInline('在「/tmp/x/y.log」里，还有 ~/a/b.md.'))).toEqual(['/tmp/x/y.log', '~/a/b.md'])
    expect(links(parseInline('改了 src/main/index.ts:12 和 /Users/me/p/src/a.ts:30'))).toEqual(['/Users/me/p/src/a.ts:30'])
  })
  it('L2 不是路径的不动：and/or、1/2、/help、网址里的、单独一级', () => {
    expect(links(parseInline('and/or 1/2 打 /help 看帮助，或 /tmp'))).toEqual([])
    expect(links(parseInline('看 https://a.test/x/y'))).toEqual(['https://a.test/x/y'])
  })
  it('L3 行内代码整段是本机路径的：照代码样式显示、但能点；别的行内代码、代码块不变', () => {
    expect(parseInline('**验收页：** `~/Documents/t/验收页.html`')).toEqual([
      { t: 'b', c: [{ t: 'text', v: '验收页：' }] },
      { t: 'text', v: ' ' },
      { t: 'link', href: '~/Documents/t/验收页.html', c: [{ t: 'code', v: '~/Documents/t/验收页.html' }] }
    ])
    expect(links(parseInline('跑 `cat /tmp/a/b` 和 `/help`'))).toEqual([])
    expect(parseMarkdown('```\n/Users/me/a/b.html\n```')).toEqual([{ t: 'pre', v: '/Users/me/a/b.html' }])
  })
  it('L4 表格：表头、对齐行、表体；紧跟在一行字后面也认；单元格里照样有加粗、代码；列数对齐', () => {
    const b = parseMarkdown(['**改前改后：**', '| 情况 | 改前 | 改后 |', '|---|:---:|---:|', '| 一条 `- [x]` | 共 2 条 | **共 2 条，做完 1 条** |', '| 少一格 | 甲 |', '', '后面一段'].join('\n'))
    expect(b.map((x) => x.t)).toEqual(['p', 'table', 'p'])
    const t = b[1] as Extract<(typeof b)[number], { t: 'table' }>
    expect(t.align).toEqual([undefined, 'center', 'right'])
    expect(t.head).toEqual([[{ t: 'text', v: '情况' }], [{ t: 'text', v: '改前' }], [{ t: 'text', v: '改后' }]])
    expect(t.rows[0]![0]).toEqual([{ t: 'text', v: '一条 ' }, { t: 'code', v: '- [x]' }])
    expect(t.rows[0]![2]).toEqual([{ t: 'b', c: [{ t: 'text', v: '共 2 条，做完 1 条' }] }])
    expect(t.rows[1]!.length).toBe(3)
  })
  it('L5 不是表格的竖线不动：只有一行、对齐行列数对不上、代码里的竖线', () => {
    expect(parseMarkdown('a | b').map((x) => x.t)).toEqual(['p'])
    expect(parseMarkdown('| a | b |\n|---|').map((x) => x.t)).toEqual(['p'])
    const t = parseMarkdown('| 命令 | 说明 |\n|---|---|\n| `a \\| b` | 管道 |')[0] as { t: string; rows: unknown[][] }
    expect(t.t).toBe('table')
    expect(t.rows[0]!.length).toBe(2)
  })
})

describe('首审补的', () => {
  const links = (xs: ReturnType<typeof parseInline>) => xs.filter((x) => x.t === 'link').map((x) => (x as { href: string }).href)
  it('L6 中文相对路径、带中文目录的网址不截出半截假链接', () => {
    expect(links(parseInline('改了 任务材料/处理.md 和 文档/设计/a.md'))).toEqual([])
    expect(links(parseInline('看 https://a.test/文档/x/y'))).toEqual(['https://a.test/'])
  })
  it('L7 目录结尾的斜杠、中文弯引号、行内代码里带空格的路径都认；带命令的代码不认', () => {
    expect(links(parseInline('在 ~/Documents/a/ 里'))).toEqual(['~/Documents/a/'])
    expect(links(parseInline('“/Users/me/a/b.html”'))).toEqual(['/Users/me/a/b.html'])
    expect(links(parseInline('`/Users/me/My Docs/验收页.html`'))).toEqual(['/Users/me/My Docs/验收页.html'])
    expect(links(parseInline('`/bin/ls -la /tmp`'))).toEqual([])
  })
  it('L8 表格后面紧跟的标题、列表、引用不吞进表格；标题不当表头', () => {
    const b = parseMarkdown('| a | b |\n|---|---|\n| 1 | 2 |\n## 下一步 | 说明\n- 一条 | 带竖线')
    expect(b.map((x) => x.t)).toEqual(['table', 'h', 'ul'])
    expect(parseMarkdown('## 标题 | x\n|---|---|').map((x) => x.t)[0]).toBe('h')
  })
  it('L9 验收步骤列表里缩进着的表格排成表格', () => {
    const b = parseMarkdown('1. 看改前改后：\n   | 情况 | 改前 | 改后 |\n   |---|---|---|\n   | 甲 | 1 | 2 |\n2. 回可以')
    const ol = b[0] as { t: string; items: Array<{ sub?: Array<{ t: string }> }> }
    expect(ol.t).toBe('ol')
    expect(ol.items[0]!.sub?.map((x) => x.t)).toEqual(['table'])
    expect(ol.items.length).toBe(2)
  })
})

describe('复查补的', () => {
  const links = (xs: ReturnType<typeof parseInline>) => xs.filter((x) => x.t === 'link').map((x) => (x as { href: string }).href)
  it('L10 方括号包着的认；一级加斜线的不认；代码里带「 - 」的文件名认；带参数、子命令的命令不认', () => {
    expect(links(parseInline('[/Users/me/a/b.html]'))).toEqual(['/Users/me/a/b.html'])
    expect(links(parseInline('输出在 /tmp/ 里，打 /help/'))).toEqual([])
    expect(links(parseInline('`~/审阅/验收页 - 第二版.html`'))).toEqual(['~/审阅/验收页 - 第二版.html'])
    expect(links(parseInline('`/usr/bin/git status` 和 `/bin/sh check.sh`'))).toEqual([])
  })
})

describe('体检补的', () => {
  const links = (xs: ReturnType<typeof parseInline>) => xs.filter((x) => x.t === 'link').map((x) => (x as { href: string }).href)
  it('L11 表格后面紧跟一句带竖线的说明：不吞进表格、不丢字；表体多出的格并进最后一格', () => {
    const b = parseMarkdown('| a | b |\n|---|---|\n| 1 | 2 | 3 |\n然后打开 设置 | 验收 | 最新结果')
    expect(b.map((x) => x.t)).toEqual(['table', 'p'])
    expect((b[0] as { rows: unknown[][] }).rows[0]![1]).toEqual([{ t: 'text', v: '2 | 3' }])
    expect(JSON.stringify(b[1])).toContain('最新结果')
  })
  it('L12 代码里带空格的目录、带行号的源码位置能点；紧贴加粗标签的路径能点', () => {
    expect(links(parseInline('`~/Workspace/My Project` 和 `~/Workspace/My Project/src/app.ts:42`'))).toEqual(['~/Workspace/My Project', '~/Workspace/My Project/src/app.ts:42'])
    expect(links(parseInline('**验收页：**~/审阅/验收页.html'))).toEqual(['~/审阅/验收页.html'])
  })
})
