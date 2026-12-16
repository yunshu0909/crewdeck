import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WhatsNew } from '../../src/main/whats-new'
import { compareVersions, dayText, inlineParts, kindOf, parseChangelog, planWhatsNew, type 版本记录 } from '../../src/shared/whats-new'
import { REPO, tempPlace, writeEmployee, goodConfig } from './helpers'

// 更新内容（#113）：定稿 specs/更新内容/定稿，场景 S0～S7、规则 R1～R7。只用假更新日志和临时状态目录。

const FAKE = `# 更新日志

## 还没发版

- 新功能：还没发的这条不显示。

## 0.9.30 · 2026-12-16

- 修复：按发送后你那句马上出现在对话里。
- 新功能：重启后第一次打开新版，会弹一张卡说这一版改了什么，用 \`更新日志.md\` 里的 **原话**。

## 0.9.29 · 2026-12-15

- 新功能：断网时新活先排着。

## 0.9.28 · 2026-12-15

- 新功能：对话里交付的本机网页可点「打开」旁的文件夹。

## 0.9.27 · 2026-12-14

- 新功能：选第三方模型也能派活。
- 修复：慢启动不再过早报错。

## 0.9.26 · 2026-12-14

- 新功能：例行任务也会照它选的模型到点跑。
- 修复：接回很长的 Codex 对话时不再弹 JavaScript 错误。

## 0.9.25 · 2026-12-14

- 新功能：左侧栏换成紧凑清单。

## 0.9.24 · 2026-12-13

- 设置里能统一存 API 密钥。

- 修一个长对话卡住的问题。

## 0.9.23 · 2026-12-12

- 不再误报额度用完。
`

const versions = (list: 版本记录[]) => list.map((v) => v.版本)

describe('解析更新日志（R1、R7）', () => {
  const all = parseChangelog(FAKE)

  it('只认「## 版本 · 日期」小节，跳过「还没发版」，新的在前', () => {
    expect(versions(all)).toEqual(['0.9.30', '0.9.29', '0.9.28', '0.9.27', '0.9.26', '0.9.25', '0.9.24', '0.9.23'])
    expect(all[0]!.日期).toBe('2026-12-16')
    expect(JSON.stringify(all)).not.toContain('还没发的这条')
  })

  it('条目开头「新功能：」「修复：」认类型，显示文字去掉这几个字；原文其余照留', () => {
    expect(all[0]!.条目).toEqual([
      { 类型: '修复', 文字: '按发送后你那句马上出现在对话里。' },
      { 类型: '新功能', 文字: '重启后第一次打开新版，会弹一张卡说这一版改了什么，用 `更新日志.md` 里的 **原话**。' }
    ])
  })

  it('条目之间隔着空行也照收；没标类型的按字面猜（R7）', () => {
    expect(all.find((v) => v.版本 === '0.9.24')!.条目).toEqual([
      { 类型: '新功能', 文字: '设置里能统一存 API 密钥。' },
      { 类型: '修复', 文字: '修一个长对话卡住的问题。' }
    ])
    expect(kindOf('修复接回很长的 Codex 对话时可能弹出错误')).toEqual({ 类型: '修复', 文字: '修复接回很长的 Codex 对话时可能弹出错误' })
    expect(kindOf('不再误报额度用完').类型).toBe('修复')
    expect(kindOf('慢启动偶尔崩溃').类型).toBe('修复')
    expect(kindOf('设置里能看版本').类型).toBe('新功能')
    expect(kindOf('修复: 半角冒号也认').文字).toBe('半角冒号也认')
  })

  it('读不出版本小节（空文件、乱写）给空列表，不抛错', () => {
    expect(parseChangelog('')).toEqual([])
    expect(parseChangelog('# 更新日志\n\n## 还没发版\n\n- 新功能：x\n\n## 不是版本\n\n- y\n')).toEqual([])
  })

  it('真的更新日志：0.9.25～0.9.29 每条都标了类型，照交互稿：0.9.27 第 3、4 条和 0.9.26 第 2 条是修复', () => {
    const text = fs.readFileSync(path.join(REPO, '更新日志.md'), 'utf8')
    const lines = text.split(/^## /m).filter((s) => /^0\.9\.(2[5-9]) · /.test(s)).flatMap((s) => s.split('\n').filter((l) => l.startsWith('- ')))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line).toMatch(/^- (新功能|修复)：/)
    const real = parseChangelog(text)
    const kinds = (v: string) => real.find((x) => x.版本 === v)!.条目.map((i) => i.类型)
    expect(kinds('0.9.27')).toEqual(['新功能', '新功能', '修复', '修复'])
    expect(kinds('0.9.26')).toEqual(['新功能', '修复'])
    for (const v of ['0.9.29', '0.9.28', '0.9.25']) expect(kinds(v).every((k) => k === '新功能')).toBe(true)
    // 这件自己也写了一条「新功能：」（先在「还没发版」，定版后随版本小节走）
    expect(text).toMatch(/^- 新功能：重启后第一次打开新版.*设置「关于」/m)
  })

  it('版本号按数字比，日期写成「12 月 16 日」', () => {
    expect(compareVersions('0.9.30', '0.9.29')).toBeGreaterThan(0)
    expect(compareVersions('0.10.0', '0.9.30')).toBeGreaterThan(0)
    expect(compareVersions('0.9.3', '0.9.3')).toBe(0)
    expect(compareVersions('0.9.2', '0.9.10')).toBeLessThan(0)
    expect(dayText('2026-12-16')).toBe('12 月 16 日')
    expect(dayText('2026-01-05')).toBe('1 月 5 日')
  })

  it('行内只认粗体和行内代码，其余（含尖括号）原样当文字（R5）', () => {
    expect(inlineParts('用 `a<b>` 和 **粗** 再 <script>x</script>')).toEqual([
      { 样子: '字', 字: '用 ' },
      { 样子: '代码', 字: 'a<b>' },
      { 样子: '字', 字: ' 和 ' },
      { 样子: '粗', 字: '粗' },
      { 样子: '字', 字: ' 再 <script>x</script>' }
    ])
    expect(inlineParts('落单的 ` 和 ** 照原样')).toEqual([{ 样子: '字', 字: '落单的 ` 和 ** 照原样' }])
  })
})

describe('什么时候弹、弹什么（S0～S7）', () => {
  const all = parseChangelog(FAKE)
  const plan = (当前: string, 上次: string | undefined, 老用户 = true) => planWhatsNew({ 记录: all, 当前, 上次, 老用户 })

  it('S1 升一版：副行「从 0.9.29 升上来 · 12 月 16 日」，只列这一版', () => {
    const p = plan('0.9.30', '0.9.29')
    expect(p.卡?.版本).toBe('0.9.30')
    expect(p.卡?.副行).toBe('从 0.9.29 升上来 · 12 月 16 日')
    expect(versions(p.卡!.版本们)).toEqual(['0.9.30'])
    expect(p.记下).toBeFalsy()
  })

  it('S2 跳几版：副行「从 0.9.26 升上来 · 共 4 版」，新的在前全部列', () => {
    const p = plan('0.9.30', '0.9.26')
    expect(p.卡?.副行).toBe('从 0.9.26 升上来 · 共 4 版')
    expect(versions(p.卡!.版本们)).toEqual(['0.9.30', '0.9.29', '0.9.28', '0.9.27'])
  })

  it('S3 跳超过 5 版：副行写共几版、只列最近 5 版', () => {
    const p = plan('0.9.30', '0.9.13')
    expect(p.卡?.副行).toBe('从 0.9.13 升上来 · 共 8 版，只列最近 5 版')
    expect(versions(p.卡!.版本们)).toEqual(['0.9.30', '0.9.29', '0.9.28', '0.9.27', '0.9.26'])
  })

  it('正好 5 版不写「只列」', () => {
    expect(plan('0.9.30', '0.9.25').卡?.副行).toBe('从 0.9.25 升上来 · 共 5 版')
  })

  it('S0 老用户第一次碰到（没记过版本）：照弹，只列当前版，副行只写日期', () => {
    const p = plan('0.9.30', undefined, true)
    expect(p.卡?.副行).toBe('12 月 16 日')
    expect(versions(p.卡!.版本们)).toEqual(['0.9.30'])
  })

  it('S6 真新装：不弹，马上记下当前版本', () => {
    expect(plan('0.9.30', undefined, false)).toEqual({ 记下: true })
  })

  it('S7 降级、版本没变、更新日志里找不到当前版：不弹也不改记录', () => {
    expect(plan('0.9.29', '0.9.30')).toEqual({})
    expect(plan('0.9.30', '0.9.30')).toEqual({})
    expect(plan('0.9.31', '0.9.29')).toEqual({})
    expect(plan('0.9.31', undefined, true)).toEqual({})
    expect(planWhatsNew({ 记录: [], 当前: '0.9.30', 上次: '0.9.29', 老用户: true })).toEqual({})
  })
})

describe('主进程：记「上次看过」与读打包里的更新日志', () => {
  const setup = (opts: { seen?: string; employee?: boolean; stateJunk?: boolean; version?: string; test?: boolean } = {}) => {
    const place = tempPlace()
    const file = path.join(place.root, '假更新日志.md')
    fs.writeFileSync(file, FAKE)
    if (opts.seen) fs.writeFileSync(path.join(place.state, '更新内容.json'), JSON.stringify({ 上次看过: opts.seen }))
    if (opts.employee) writeEmployee(place.root, '研发员工', goodConfig())
    if (opts.stateJunk) fs.writeFileSync(path.join(place.state, '侧栏已看.json'), '{}')
    // Electron 启动时自己建的 electron 目录不算「用过 Crewdeck」
    fs.mkdirSync(path.join(place.state, 'electron'), { recursive: true })
    const make = () => new WhatsNew(place, opts.version ?? '0.9.30', file, { test: opts.test ?? false })
    const seen = () => {
      try {
        return (JSON.parse(fs.readFileSync(path.join(place.state, '更新内容.json'), 'utf8')) as { 上次看过?: string }).上次看过
      } catch {
        return undefined
      }
    }
    return { place, file, make, seen }
  }

  it('升一版的老用户：给卡；点过「看过」记下当前版，重启不再给', () => {
    const s = setup({ seen: '0.9.29', employee: true })
    const w = s.make()
    expect(w.handle(undefined)?.副行).toBe('从 0.9.29 升上来 · 12 月 16 日')
    expect(w.handle('seen')).toBeUndefined()
    expect(s.seen()).toBe('0.9.30')
    expect(w.handle(undefined)).toBeUndefined()
    expect(s.make().handle(undefined)).toBeUndefined()
  })

  it('S0：没记过版本但已有员工或 Crewdeck 状态，照弹只列当前版', () => {
    expect(setup({ employee: true }).make().handle(undefined)?.副行).toBe('12 月 16 日')
    expect(setup({ stateJunk: true }).make().handle(undefined)?.副行).toBe('12 月 16 日')
  })

  it('S6：什么都没有的新装不弹，启动时就记下当前版', () => {
    const s = setup()
    expect(s.make().handle(undefined)).toBeUndefined()
    expect(s.seen()).toBe('0.9.30')
  })

  it('S7：找不到当前版不弹、不改记录；设置照常列能读到的最近 5 版', () => {
    const s = setup({ seen: '0.9.29', employee: true, version: '0.9.31' })
    const w = s.make()
    expect(w.handle(undefined)).toBeUndefined()
    expect(s.seen()).toBe('0.9.29')
    expect(versions(w.recent())).toEqual(['0.9.30', '0.9.29', '0.9.28', '0.9.27', '0.9.26'])
  })

  it('记录文件坏了当没记过；更新日志读不出时不弹、设置列空', () => {
    const s = setup({ employee: true })
    fs.writeFileSync(path.join(s.place.state, '更新内容.json'), '{坏')
    expect(s.make().handle(undefined)?.副行).toBe('12 月 16 日')
    fs.rmSync(s.file)
    const w = s.make()
    expect(w.handle(undefined)).toBeUndefined()
    expect(w.recent()).toEqual([])
  })

  describe('读不出记录时分清三种情况（审核 1-1）', () => {
    afterEach(() => vi.restoreAllMocks())
    // 只让记录文件这一份读失败（像被拿掉读权限、磁盘报错），别的照常
    const failRead = (code: 'EIO' | 'EACCES') => {
      const real = fs.readFileSync
      return vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (typeof file === 'string' && path.basename(file) === '更新内容.json') throw Object.assign(new Error(code), { code })
        return (real as (...a: unknown[]) => unknown)(file, ...rest)
      }) as typeof fs.readFileSync)
    }

    it('系统读失败：同版、降级、升版都这次不弹，关卡也不回写，原记录（含较高的已看版本）留着；连着几次启动都不弹', () => {
      for (const seen of ['0.9.30', '0.9.31', '0.9.29']) {
        const s = setup({ seen, employee: true })
        const spy = failRead(seen === '0.9.31' ? 'EACCES' : 'EIO')
        for (let i = 0; i < 3; i++) {
          const w = s.make()
          expect(w.handle(undefined)).toBeUndefined()
          expect(w.handle('seen')).toBeUndefined()
        }
        spy.mockRestore()
        expect(s.seen()).toBe(seen)
      }
    })

    it('系统读失败恢复后照常判断：之后再升版仍弹，关掉才记下', () => {
      const s = setup({ seen: '0.9.29', employee: true })
      const spy = failRead('EIO')
      expect(s.make().handle(undefined)).toBeUndefined()
      spy.mockRestore()
      expect(s.seen()).toBe('0.9.29')
      const w = s.make()
      expect(w.handle(undefined)?.副行).toBe('从 0.9.29 升上来 · 12 月 16 日')
      w.handle('seen')
      expect(s.seen()).toBe('0.9.30')
    })

    it('文件不存在与内容坏了照旧：老用户只弹当前版一次，关掉后记下', () => {
      const s = setup({ employee: true })
      fs.writeFileSync(path.join(s.place.state, '更新内容.json'), '{坏')
      const w = s.make()
      expect(w.handle(undefined)?.副行).toBe('12 月 16 日')
      w.handle('seen')
      expect(s.seen()).toBe('0.9.30')
      expect(s.make().handle(undefined)).toBeUndefined()
    })

    it('状态目录读失败又没有记录：分不清新老用户，这次不弹也不记', () => {
      const s = setup()
      const real = fs.readdirSync
      vi.spyOn(fs, 'readdirSync').mockImplementation(((dir: fs.PathLike, ...rest: unknown[]) => {
        if (String(dir) === s.place.state) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
        return (real as (...a: unknown[]) => unknown)(dir, ...rest)
      }) as typeof fs.readdirSync)
      expect(s.make().handle(undefined)).toBeUndefined()
      expect(s.seen()).toBeUndefined()
    })

    it('写入和清理临时文件同时失败：异常不逸出（新装启动时记、关卡时记都不抛），下次照常', () => {
      const fresh = setup()
      const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      })
      const rm = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
        throw Object.assign(new Error('EACCES lstat'), { code: 'EACCES' })
      })
      expect(() => fresh.make()).not.toThrow()
      const old = setup({ seen: '0.9.29', employee: true })
      const w = old.make()
      expect(w.handle(undefined)?.版本).toBe('0.9.30')
      expect(() => w.handle('seen')).not.toThrow()
      expect(old.seen()).toBe('0.9.29')
      rename.mockRestore()
      rm.mockRestore()
      const again = old.make()
      expect(again.handle(undefined)?.版本).toBe('0.9.30')
      again.handle('seen')
      expect(old.seen()).toBe('0.9.30')
    })
  })

  it('新装首次写记录中断只留下本功能的临时文件：仍算新装不弹（审核 1-3）；另有真实状态仍算老用户', () => {
    const s = setup()
    fs.writeFileSync(path.join(s.place.state, '更新内容.json.4321.1765900000000.tmp'), '{"上次看过":"0.9.30"')
    expect(s.make().handle(undefined)).toBeUndefined()
    expect(s.seen()).toBe('0.9.30')
    const t = setup({ stateJunk: true })
    fs.writeFileSync(path.join(t.place.state, '更新内容.json.4321.1765900000000.tmp'), '')
    expect(t.make().handle(undefined)?.副行).toBe('12 月 16 日')
    // 名字只是像的别的文件照样算用过
    const u = setup()
    fs.writeFileSync(path.join(u.place.state, '更新内容.json.备份'), '{}')
    expect(u.make().handle(undefined)?.副行).toBe('12 月 16 日')
  })

  it('测试模式默认不弹也不写记录（别的窗口测试不被卡挡住），设 CREWDECK_WHATS_NEW=1 才照常', () => {
    const s = setup({ seen: '0.9.29', employee: true, test: true })
    const before = process.env.CREWDECK_WHATS_NEW
    try {
      delete process.env.CREWDECK_WHATS_NEW
      const off = s.make()
      expect(off.handle(undefined)).toBeUndefined()
      expect(off.handle('seen')).toBeUndefined()
      expect(s.seen()).toBe('0.9.29')
      expect(off.recent()).toHaveLength(5)
      process.env.CREWDECK_WHATS_NEW = '1'
      expect(s.make().handle(undefined)?.版本).toBe('0.9.30')
    } finally {
      if (before === undefined) delete process.env.CREWDECK_WHATS_NEW
      else process.env.CREWDECK_WHATS_NEW = before
    }
  })

  it('开发模式和打包后都从程序目录上两级读更新日志（打包脚本把它复制进应用）', () => {
    const pack = fs.readFileSync(path.join(REPO, 'scripts', 'pack-app.mjs'), 'utf8')
    expect(pack).toMatch(/cpSync\(path\.join\(REPO, '更新日志\.md'\), path\.join\(appDir, '更新日志\.md'\)\)/)
    const main = fs.readFileSync(path.join(REPO, 'src', 'main', 'index.ts'), 'utf8')
    expect(main).toMatch(/new WhatsNew\(place, currentVersion, path\.join\(here, '\.\.', '\.\.', '更新日志\.md'\)/)
  })
})
