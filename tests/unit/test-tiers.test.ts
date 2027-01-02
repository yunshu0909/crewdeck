import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import pkg from '../../package.json'

describe('测试入口', () => {
  it('保留原来的完整检查，允许单独选择打包、应用、核心、相关、合并和定版', () => {
    expect(pkg.scripts).toMatchObject({
      test: 'npm run typecheck && vitest run && electron-vite build && playwright test',
      'test:unit': 'vitest run',
      'test:e2e': 'electron-vite build && playwright test',
      'test:pack': 'node scripts/test-tiers.mjs pack',
      'test:e2e:app': 'node scripts/test-tiers.mjs app',
      'test:e2e:core': 'node scripts/test-tiers.mjs core',
      'test:related': 'node scripts/test-tiers.mjs related',
      'test:merge': 'node scripts/test-tiers.mjs merge',
      'test:release': 'node scripts/test-tiers.mjs release',
      'test:flaky': 'node scripts/test-tiers.mjs flaky'
    })
  })
})

// 入口和登记表是直接给 Node 跑的 ES 模块，和真正的命令共用一套选组。
const load = createRequire(import.meta.url)
const { groups, groupsForTest, core, alone } = load('../test-groups.mjs')
const { createPlan, execute, lanesFrom } = load('../../scripts/test-tiers.mjs')
const { flakyCommand, holdReasons, judge, passedAlone, readLedger, readReport, rerunCommand, withReport } = load('../../scripts/test-flaky.mjs')
const windows = fs.readdirSync('tests/e2e', { recursive: true, encoding: 'utf8' })
  .filter(f => f.endsWith('.e2e.ts')).map(f => 'tests/e2e/' + f).sort()
const pack = 'tests/e2e/pack.e2e.ts'

const merge = (file: string, ...hunks: string[]) => createPlan('merge', [{ file, hunks }])
const related = (file: string, ...hunks: string[]) => createPlan('related', [{ file, hunks }])
const stepNames = (plan: any) => plan.steps.map((s: any) => [s.cmd, ...s.args.slice(0, 2)].join(' '))
const grep = (plan: any) => {
  const args = plan.steps.at(-1).args
  return new RegExp(args[args.indexOf('--grep') + 1])
}

describe('窗口测试登记', () => {
  it('磁盘递归清点，既没有漏掉的文件，也不登记已经不存在的测试', () => {
    expect(windows.filter(f => !groupsForTest(f).length)).toEqual([])
    for (const group of Object.values(groups) as { e2e: string[] }[]) {
      for (const stem of group.e2e) expect(windows).toContain('tests/e2e/' + stem + '.e2e.ts')
    }
    expect(groupsForTest(pack)).toEqual(['pack'])
    expect(groupsForTest('tests/e2e/new/unknown.e2e.ts')).toEqual([])
    expect(groupsForTest('tests/e2e/brain-unregistered.e2e.ts')).toEqual([])
  })

  it.each([
    ['sidebar-groups', 'sidebar'], ['api-keys', 'settings-keys'], ['skills-panel', 'profile-skills']
  ])('在途的 %s 合入即归组', (name, group) => {
    const file = 'tests/e2e/' + name + '.e2e.ts'
    expect(groupsForTest(file)).toContain(group)
    expect(createPlan('related', [{ file }], [...windows, file]).info.窗口文件列表).toContain(file)
  })

  it('核心标题前缀与文件一起定位，必须各自匹配一个真实用例', () => {
    const plan = createPlan('core')
    const filter = grep(plan)
    let count = 0
    for (const [stem, prefixes] of Object.entries(core) as [string, string[]][]) {
      const file = 'tests/e2e/' + stem + '.e2e.ts'
      expect(plan.info.窗口文件列表).toContain(file)
      const titles = [...fs.readFileSync(file, 'utf8').matchAll(/^test\('([^']+)'\s*,/gm)].map(m => m[1]!)
      for (const prefix of prefixes) {
        const hits = titles.filter(title => title.startsWith(prefix))
        expect(hits, stem + ' ' + prefix).toHaveLength(1)
        expect(filter.test(stem + '.e2e.ts ' + hits[0])).toBe(true)
      }
      expect(titles.filter(title => filter.test(stem + '.e2e.ts ' + title))).toHaveLength(prefixes.length)
      count += prefixes.length
    }
    expect(count).toBeGreaterThanOrEqual(20)
    expect(count).toBeLessThanOrEqual(25)
    expect(filter.test('brain.e2e.ts V30 不是 V3')).toBe(false)
    expect(filter.test('window.e2e.ts V1 不同文件')).toBe(false)
  })

  it('应用、打包分别构建，只在定版时默认一起跑', () => {
    expect(createPlan('pack').info.窗口文件列表).toEqual([pack])
    expect(createPlan('app').info.窗口文件列表).toEqual(windows.filter(f => f !== pack))
    expect(createPlan('release').info.窗口文件列表).toEqual(windows)
    for (const mode of ['core', 'pack', 'app']) {
      expect(stepNames(createPlan(mode))).toEqual(['npx electron-vite build', 'npx playwright test'])
    }
  })
})

describe('按改动选组', () => {
  it('合并前一律完整测一次：再小的界面改动也跑全部应用窗口，只构建一次，窗口先一起跑、再单独跑', () => {
    const plan = merge('src/renderer/components/Sidebar.tsx')
    expect(plan.info.应跑组).toEqual(['typecheck', 'test:unit', 'build', 'test:e2e:app', 'test:e2e:alone'])
    expect(plan.info.升级全套).toBe(true)
    expect(plan.info.升级原因).toEqual(['合并前完整测一次'])
    expect(stepNames(plan)).toEqual(['npm run typecheck', 'npm run test:unit', 'npx electron-vite build', 'npx playwright test', 'npx playwright test'])
    expect(plan.info.窗口文件列表).toEqual(windows.filter(f => f !== pack))
    expect(plan.steps.at(-1).args).not.toContain('--grep')
  })

  it('量卡顿的、会重建 out 的，等别的窗口都跑完再一个一个跑；两批合起来一个不少、不重复', () => {
    expect(alone.map((stem: string) => 'tests/e2e/' + stem + '.e2e.ts').every((f: string) => windows.includes(f))).toBe(true)
    for (const mode of ['merge', 'release']) {
      const plan = createPlan(mode, [{ file: 'src/renderer/components/Sidebar.tsx' }])
      plan.steps = plan.steps.slice(-2)
      const filesOf = (args: string[]) => windows.filter(f => args.some(a => a.startsWith('/') && new RegExp(a).test('/' + f)))
      const [together, single] = plan.steps.map((s: any) => filesOf(s.args)) as [string[], string[]]
      expect(single).toEqual(mode === 'release' ? [pack, 'tests/e2e/usage-tail.e2e.ts'] : ['tests/e2e/usage-tail.e2e.ts'])
      expect([...together, ...single].sort()).toEqual(plan.info.窗口文件列表)
      const workers: string[] = []
      const code = execute(plan, { commit: 'a'.repeat(40), base: 'b'.repeat(40), lanes: 4, ledger: '/不会写到', runId: '这一次' }, (_cmd: string, args: string[], env: Record<string, string>) => {
        workers.push(args.find(a => a.startsWith('--workers='))!)
        fs.writeFileSync(env.PLAYWRIGHT_JSON_OUTPUT_FILE!, JSON.stringify({ config: { rootDir: path.resolve('tests/e2e') }, errors: [],
          suites: filesOf(args).map(f => ({ title: f, specs: [{ file: f.slice('tests/e2e/'.length), line: 1, title: '一条',
            tests: [{ status: 'expected', expectedStatus: 'passed', annotations: [], results: [{ duration: 1, errors: [] }] }] }] })) }))
        return 0
      })
      expect(code, mode).toBe(0)
      expect(workers, mode).toEqual(['--workers=4', '--workers=1'])
    }
  })

  it('只改了文档或单测本身：不开窗口', () => {
    for (const file of ['AGENTS.md', 'docs/说明.md', 'tests/unit/viewer.test.ts', 'tests/unit/test-tiers.test.ts']) {
      expect(merge(file).info.应跑组).toEqual(['typecheck', 'test:unit'])
      expect(merge(file).info.窗口文件列表).toEqual([])
    }
    expect(createPlan('merge', [{ file: 'AGENTS.md' }, { file: 'src/main/viewer.ts' }]).info.升级全套).toBe(true)
    expect(merge('templates/说明.md').info.升级全套).toBe(true) // 随软件发出去的模板不算文档
    expect(merge('tests/e2e/viewer.e2e.ts').info.升级全套).toBe(true)
  })

  it.each([
    ['src/main/index.ts', "+handle('crewdeck:sidebar', read)", 'sidebar'],
    ['src/main/index.ts', "+mainWindow.webContents.send('crewdeck:quota-invalid', 脑)", 'quota'],
    ['src/main/index.ts', "+handle('crewdeck:brain-access', read)", 'access'],
    ['src/renderer/settings/SettingsWindow.tsx', "-type Tab = 'usage' | 'notify'\n+type Tab = 'usage' | 'skills' | 'notify'", 'profile-skills'],
    ['src/renderer/styles/app.css', '+.quota-retry { display: flex }', 'quota'],
    ['src/preload/index.ts', "+invoke('crewdeck:api-keys')", 'settings-keys'],
    ['src/shared/types.ts', '+  noteQuota(id: string): void', 'quota'],
    ['src/renderer/App.tsx', "+import { SkillsTab } from './settings/SkillsTab'", 'profile-skills'],
    ['src/renderer/App.tsx', '+<ProgressTray />', 'progress'],
    ['src/renderer/settings/SettingsWindow.tsx', "+  ['usage', '用量'],", 'usage'],
    ['src/renderer/SettingsWindow.tsx', '+<ApiKeysTab />', 'settings-keys'],
    ['src/renderer/styles/app.css', '-.sidebar-row { color: red }', 'sidebar'],
    ['src/renderer/app.css', '+.brain-popup { width: 12em }', 'brain']
  ])('%s 只影响 %s 时按上下文分流', (file, hunk, group) => {
    const { info } = related(file, hunk)
    expect(info.升级原因).toEqual([])
    expect(info.应跑组).toEqual(['related:unit', 'build', group])
  })

  it.each([
    ['src/main/index.ts', "+app.on('before-quit', () => sidebar.save())"],
    ['src/main/index.ts', "+handle('crewdeck:unknown', () => read())"],
    ['src/main/index.ts', "+handle('crewdeck:sidebar', read)\n+handle('crewdeck:unknown', read)"],
    ['src/renderer/App.tsx', "+import Sidebar from './components/Sidebar'\n+import Other from './other'"],
    ['src/main/relay.ts', '+this.reclaimChildren()'],
    ['src/main/send-queue.ts', '+this.scheduleNext()'],
    ['src/main/index.ts', '+if (quitting) saveSidebar()'],
    ['src/main/index.ts', "+handle('crewdeck:provider-list', read)", "+handle('crewdeck:quota', read)"],
    ['src/renderer/App.tsx', '+<Sidebar />', '+<QuotaTab />'],
    ['src/renderer/App.tsx', '+<Sidebar />', '+doSomethingElse()'],
    ['src/renderer/styles/app.css', '+.sidebar {}\n+.quota {}'],
    ['src/main/api-keys/vault.ts'], ['src/main/tasks/scheduler.ts'], ['src/main/employees/store.ts'],
    ['src/main/migrations/v1.ts'], ['src/main/brains/unregistered.ts'], ['src/new/thing.ts'],
    ['src/main/notify.ts', '+process.kill(pid)'], ['src/main/notify.ts', '+migrateData()'],
    ['playwright.config.ts'], ['vitest.config.ts'], ['tests/e2e/helpers.ts'],
    ['scripts/test-tiers.mjs'], ['tests/test-groups.mjs'], ['tests/e2e/unassigned.e2e.ts']
  ])('风险或不明归属时跑全应用 %s %s', (file, ...hunks) => {
    const { info } = merge(file, ...hunks)
    expect(info.升级全套).toBe(true)
    expect(info.升级原因.join(' ')).toContain(file)
    expect(info.窗口文件列表).toEqual(windows.filter(f => f !== pack))
  })

  it.each(['scripts/make-icon.mjs', 'scripts/pack-app.mjs', pack])('改打包必须连同应用一起跑 %s', file => {
    expect(merge(file).info.窗口文件列表).toEqual(windows)
  })

  it('改 package.json 中的打包命令也会加上 pack', () => {
    expect(merge('package.json', '+"pack": "node scripts/pack-app.mjs"').info.窗口文件列表).toEqual(windows)
  })

  it('胶囊改动即使还没改碰撞的测试，也会覆盖历史模型和窗口内容安全用例', () => {
    const plan = related('src/renderer/components/BrainBadge.tsx')
    expect(plan.info.升级全套).toBe(false)
    expect(plan.info.窗口文件列表).toContain('tests/e2e/drop-zcode.e2e.ts')
  })

  it('共享用例的改动整文件必跑，不把使用同一测试文件的其他能力都算成产品变化', () => {
    const plan = createPlan('related', [
      { file: 'src/main/brains/access.ts' },
      { file: 'tests/e2e/brain-access.e2e.ts' },
      { file: 'tests/e2e/window.e2e.ts' }
    ])
    expect(plan.info.应跑组).toEqual(['related:unit', 'build', 'access', 'related:e2e'])
    expect(plan.info.窗口文件列表).toContain('tests/e2e/window.e2e.ts')
    expect(plan.info.窗口文件列表).not.toContain('tests/e2e/v082-delete.e2e.ts')
  })

  it('不能把缺失的打包测试记成已通过', () => {
    expect(() => createPlan('release', [], windows.filter(f => f !== pack))).toThrow(/pack/)
  })

  it('相关检查兼容直接指定测试文件，源码能找到对应单测和窗口', () => {
    const file = 'tests/unit/viewer.test.ts'
    const window = 'tests/e2e/viewer.e2e.ts'
    expect(createPlan('related', [{ file: 'tests/unit/test-tiers.test.ts' }]).info.应跑组).toEqual(['related:unit'])
    const direct = createPlan('related', [{ file }, { file: window }])
    expect(direct.info.单测文件列表).toEqual([file])
    expect(direct.info.窗口文件列表).toEqual([window])
    const source = createPlan('related', [{ file: 'src/main/viewer.ts' }])
    expect(source.info.单测文件列表).toContain(file)
    expect(source.info.窗口文件列表).toContain(window)
    expect(source.info.窗口文件列表).not.toContain(pack)
  })

  it('只解释时使用真实 git 范围，不起测试或写出通过记录', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const info = JSON.parse(execFileSync(process.execPath, ['scripts/test-tiers.mjs', 'merge', '--diff', 'HEAD...HEAD', '--explain'], { encoding: 'utf8' }))
    expect(info.提交).toBe(head)
    expect(info.应跑组).toEqual(['typecheck', 'test:unit'])
    expect(info.通过组).toBeUndefined()
  })
})

describe('给合并检查的结果文件', () => {
  it.each(['merge', 'release'])('%s 通过、失败和未跑分开记，失败不重试，重跑不沿用旧证据', mode => {
    const record = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tiers-')), '测试结果.json')
    const plan = createPlan(mode, [{ file: 'src/renderer/components/Sidebar.tsx' }])
    const commit = 'a'.repeat(40)
    const base = 'b'.repeat(40)
    const required = plan.info.应跑组
    const read = () => JSON.parse(fs.readFileSync(record, 'utf8'))
    for (const failAt of [-1, 1, 3, 4]) {
      let calls = 0
      const code = execute(plan, { commit, base, record }, () => calls++ === failAt ? 7 : 0)
      expect(code).toBe(failAt < 0 ? 0 : 7)
      expect(calls).toBe(failAt < 0 ? 5 : failAt + 1)
      expect(read()).toEqual({
        提交: commit, 基准: base, 升级全套: true, 升级原因: plan.info.升级原因,
        应跑组: required, 通过组: failAt < 0 ? required : required.slice(0, failAt),
        失败组: failAt < 0 ? [] : plan.steps[failAt].labels,
        漏跑组: failAt < 0 ? [] : plan.steps.slice(failAt + 1).flatMap((s: any) => s.labels), 窗口文件列表: plan.info.窗口文件列表,
        退出码: code, 耗时秒: expect.any(Number), 窗口路数: 1, 时过时不过: [], 最慢: []
      })
    }
  })
})

describe('完整测试的入口', () => {
  const start = (args: string[], env: Record<string, string> = {}) => {
    const { TEST_RUN_ID: _a, TEST_BASE: _b, TEST_RECORD: _c, ...rest } = process.env
    try {
      execFileSync(process.execPath, ['scripts/test-tiers.mjs', ...args], { encoding: 'utf8', stdio: 'pipe', env: { ...rest, ...env } })
      return ''
    } catch (e) {
      return String((e as { stderr: string }).stderr)
    }
  }
  it('没从排队跑进来不开跑；自己写主线、范围、结果位置也不行', () => {
    expect(start(['merge'])).toContain('--完整')
    expect(start(['release'])).toContain('--完整')
    const env = { TEST_RUN_ID: 'x', TEST_BASE: 'main' }
    for (const extra of [['--base', 'HEAD~1'], ['--diff', 'HEAD~1...HEAD'], ['--record', '/tmp/x.json']]) expect(start(['merge', ...extra], env)).toContain('不用自己写')
    expect(start(['merge'], { TEST_RUN_ID: 'x' })).toContain('TEST_BASE')
  })
})

describe('没过的那几项', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flaky-'))
  const waited = 'Error: expect(locator).toBeVisible() failed\n\nExpected: visible\nReceived: <element(s) not found>\nTimeout: 5000ms'
  const wrongText = 'Error: expect(locator).toHaveText(expected) failed\n\nExpected: "狗"\nReceived: "船帆选猫还是狗？狗"\nTimeout: 5000ms'
  const quiet = { 种类: '窗口', 文件: 'tests/e2e/viewer.e2e.ts', 层: ['W1 打开文件'], 标题: 'W1 打开文件', 各条报错: [waited] }
  const spec = (title: string, status: string, error = '', extra = {}) => ({
    file: 'viewer.e2e.ts', line: 1, title,
    tests: [{ status, expectedStatus: 'passed', annotations: [], results: [{ duration: 1234, errors: error ? [{ message: error }] : [] }], ...extra }]
  })
  const windowReport = (specs: object[], errors: object[] = []) => JSON.stringify({ config: { rootDir: path.resolve('tests/e2e') }, errors, suites: [{ title: 'viewer.e2e.ts', specs }] })

  /**
   * 假装运行器：第一趟写出 first 这份报告、交回 code；之后每次单独重跑照 again 给结果（true 过、false 没过、none 一项都没选中）。
   * 只留窗口这一步，要跑的文件也只有一份。
   */
  function trial(first: string | undefined, code: number, again: Array<boolean | 'none'> = [], options: { ledger?: string; change?: string; during?: () => void } = {}) {
    const dir = tmp(), record = path.join(dir, '测试结果.json'), ledger = options.ledger ?? path.join(dir, '名单.json')
    const plan = createPlan('merge', [{ file: options.change ?? 'src/renderer/components/Sidebar.tsx' }])
    plan.steps = plan.steps.filter((s: any) => s.labels.includes('test:e2e:app'))
    plan.info.应跑组 = plan.steps[0].labels
    plan.steps[0].files = ['tests/e2e/viewer.e2e.ts']
    const calls: string[][] = []
    let next = 0
    const exit = execute(plan, { commit: 'a'.repeat(40), base: 'b'.repeat(40), record, lanes: 2, ledger, runId: '这一次' }, (_cmd: string, args: string[], env: Record<string, string>) => {
      calls.push(args)
      if (calls.length === 1) {
        if (first !== undefined) fs.writeFileSync(env.PLAYWRIGHT_JSON_OUTPUT_FILE!, first)
        return code
      }
      options.during?.()
      const title = args[args.indexOf('--grep') + 1]!.replace(/^.*viewer\\\.e2e\\\.ts /, '').replace(/\$$/, ''), how = again[next++]
      fs.writeFileSync(env.PLAYWRIGHT_JSON_OUTPUT_FILE!, windowReport(how === 'none' ? [] : [spec(title, how ? 'expected' : 'unexpected', how ? '' : waited)]))
      return how === false ? 1 : 0
    })
    return { exit, calls, ledger, result: JSON.parse(fs.readFileSync(record, 'utf8')) }
  }
  const good = spec('好的那项', 'expected')
  const slow = windowReport([good, spec('W1 打开文件', 'unexpected', waited)])

  it('照给的路数跑，记下运行号、路数、跑了几项、最慢的', () => {
    const { exit, calls, result } = trial(windowReport([good]), 0)
    expect(exit).toBe(0)
    expect(calls[0]!.join(' ')).toContain('--workers=2 --reporter=list,json')
    expect(result).toMatchObject({ 运行号: '这一次', 退出码: 0, 窗口路数: 2, 实际执行用例数: 1, 时过时不过: [], 最慢: [{ 标题: '好的那项', 秒: 1.2 }] })
  })

  it('路数收 1 到 4，没给就 1 路，别的当场报错', () => {
    expect([undefined, '1', '2', '4'].map(lanesFrom)).toEqual([1, 1, 2, 4])
    for (const bad of ['', '0', '5', '2.5', '四']) expect(() => lanesFrom(bad)).toThrow('TEST_LANES')
  })

  it('单独重跑 3 遍都过、又不碰那四样：放行，记进名单；不整套重跑；30 天内再来一次就拦', () => {
    const { exit, calls, result, ledger } = trial(slow, 1, [true, true, true])
    expect(exit).toBe(0)
    expect(calls).toHaveLength(4)
    expect(calls.slice(1).every(a => a.includes('--workers=1'))).toBe(true)
    expect(result).toMatchObject({ 失败组: [], 时过时不过: [{ 标题: 'W1 打开文件', 重跑过几遍: 3, 放行: true }] })
    expect(readLedger(ledger)).toMatchObject([{ 标题: 'W1 打开文件', 提交: 'a'.repeat(40) }])
    const second = trial(slow, 1, [true, true, true], { ledger })
    expect(second.exit).toBe(1)
    expect(second.result).toMatchObject({ 失败组: ['test:e2e:app'], 时过时不过: [{ 原因: ['30 天内第二次出现'] }] })
  })

  it('有一遍不过、或一项都没选中：当真毛病，马上停，不记成「不稳」', () => {
    for (const bad of [false, 'none'] as const) {
      const { exit, calls, result, ledger } = trial(slow, 1, [true, bad, true])
      expect(exit).toBe(1)
      expect(calls).toHaveLength(3)
      expect(result.时过时不过).toMatchObject([{ 重跑过几遍: 1, 放行: false }])
      expect(readLedger(ledger)).toEqual([])
    }
  })

  it('几项里只要有一项不放行，整趟就不算过', () => {
    const { exit, result } = trial(windowReport([spec('W1 打开文件', 'unexpected', waited), spec('W2 显示名字', 'unexpected', wrongText)]), 1, Array(6).fill(true))
    expect(exit).toBe(1)
    expect(result.时过时不过.map((x: { 放行: boolean }) => x.放行)).toEqual([true, false])
  })

  it('被打断、报告缺了坏了少了文件、外面冒出错、一下子没过很多：都不算过，也不去重跑', () => {
    const notRun = spec('没轮到', 'skipped', '', { results: [] })
    const cases: Array<[string | undefined, number]> = [
      [windowReport([spec('W1 打开文件', 'unexpected', waited), notRun]), 130],
      [windowReport([spec('W1 打开文件', 'unexpected', waited), notRun]), 1],
      [slow, 137], [slow, 5],
      [undefined, 0], ['{}', 0], ['{坏', 0], [windowReport([good, notRun]), 0], [windowReport([], []), 0],
      [windowReport([spec('W1 打开文件', 'unexpected', waited)], [{ message: '收尾时炸了' }]), 1],
      [windowReport(Array.from({ length: 11 }, (_, i) => spec('W' + i, 'unexpected', waited))), 1]
    ]
    for (const [report, code] of cases) {
      const { exit, calls, result } = trial(report, code)
      expect(exit).not.toBe(0)
      expect(calls).toHaveLength(1)
      expect(result.退出码).not.toBe(0)
      expect(result.失败组).toEqual(['test:e2e:app'])
    }
  })

  it('主动跳过的不算漏', () => {
    const skipped = spec('暂时跳过', 'skipped', '', { annotations: [{ type: 'skip' }] })
    expect(trial(windowReport([good, skipped]), 0)).toMatchObject({ exit: 0, result: { 实际执行用例数: 1 } })
  })

  it('四种不放行各认得出；只认得准「等的东西没来」才放行', () => {
    expect(holdReasons(quiet, {})).toEqual([])
    for (const 报错 of ['Test timeout of 60000ms exceeded.', 'TimeoutError: locator.click: Timeout 30000ms exceeded.', 'Error: 等不到']) expect(holdReasons({ ...quiet, 各条报错: [报错] }, {})).toEqual([])
    for (const 报错 of [wrongText, 'AssertionError: expected 1 to be 2', 'Error: 分身文件夹应当只有 1 个，实际 2', 'TypeError: x is not a function', '']) {
      expect(holdReasons({ ...quiet, 各条报错: [报错] }, {})).toEqual(['显示或数据不对，不是单纯等太久'])
    }
    // 真的 Playwright 比列表时长这样：Received 后面没有冒号；一项里先等不到、收尾又冒出数据错的也不行
    const list = 'Error: expect(locator).toHaveText(expected) failed\n\nLocator: locator(\'li\')\nTimeout: 5000ms\n\n- Expected  - 1\n+ Received  + 1\n\n  Array [\n    "颜色",\n-   "大小",\n+   "价格",\n  ]'
    for (const 各条报错 of [[list], [waited, 'Error: 清理后数据错误'], []]) expect(holdReasons({ ...quiet, 各条报错 }, {})).toEqual(['显示或数据不对，不是单纯等太久'])
    expect(holdReasons({ ...quiet, 标题: 'S5 退出时收掉后台程序' }, {})).toEqual(['跟退出、关后台程序有关'])
    expect(holdReasons({ ...quiet, 种类: '单测', 文件: 'tests/unit/task-cleanup.test.ts' }, {})).toEqual(['跟退出、关后台程序有关'])
    expect(holdReasons(quiet, { names: groupsForTest(quiet.文件) })).toEqual(['是这件改到的功能'])
    expect(holdReasons(quiet, { changed: [quiet.文件] })).toEqual(['是这件改到的功能'])
    const past = (days: number) => [{ ...quiet, 时间: new Date(Date.now() - days * 86400_000).toISOString() }]
    expect(holdReasons(quiet, { ledger: past(29) })).toEqual(['30 天内第二次出现'])
    expect(holdReasons(quiet, { ledger: past(31) })).toEqual([])
  })

  it('改到的功能照全套的计划也认得：提问卡、打包；认不出归属的不当成没关系', () => {
    const v6e = { ...quiet, 文件: 'tests/e2e/brain.e2e.ts', 标题: 'V6e 边干边问' }
    expect(holdReasons(v6e, merge('src/main/pick-choice.ts').scope)).toEqual(['是这件改到的功能'])
    expect(holdReasons({ ...quiet, 文件: pack }, merge('scripts/pack-app.mjs').scope)).toEqual(['是这件改到的功能'])
    expect(holdReasons(quiet, merge('src/new/thing.ts').scope)).toEqual(['这件改了 src/new/thing.ts，说不清跟它有没有关系'])
    expect(holdReasons(quiet, createPlan('release').scope)[0]).toContain('这一版攒的全部改动')
    expect(holdReasons(quiet, merge('src/renderer/components/Sidebar.tsx').scope)).toEqual([])
  })

  it('用例外面的收尾错、只跑其中几项（only）：真的 vitest 报出来都不算能信', () => {
    const dir = fs.mkdtempSync(path.join(path.resolve('tests/fixtures'), '临时-'))
    try {
      const { VITEST: _v, VITEST_POOL_ID: _p, VITEST_WORKER_ID: _w, NODE_ENV: _n, CI: _c, ...env } = process.env
      const run = (name: string, body: string) => {
        fs.writeFileSync(path.join(dir, name + '.case.ts'), "import { afterAll, describe, it } from 'vitest'\n" + body)
        const config = path.join(dir, name + '.config.ts'), file = path.join(dir, name + '.json')
        fs.writeFileSync(config, `export default { test: { include: ['**/${name}.case.ts'], root: ${JSON.stringify(path.resolve('.'))} } }`)
        const extra = withReport('单测', ['vitest', 'run', '--allowOnly=false', '--config=' + config], file)
        let code = 0
        try { execFileSync('npx', extra.args, { stdio: 'pipe', env: { ...env, ...extra.env } }) } catch (e) { code = (e as { status: number }).status }
        return { code, ...readReport('单测', file, path.resolve('.')) }
      }
      const bad = "it('一', () => { throw new Error('等不到') })\n"
      expect(run('plain', bad)).toMatchObject({ code: 1, broken: '' })
      const after = "afterAll(() => { throw new Error('清理后数据错误') })\n"
      expect(run('file', bad + after)).toMatchObject({ code: 1, broken: '有测试外面冒出来的错' })
      expect(run('group', `describe('组', () => { ${bad}${after} })`)).toMatchObject({ code: 1, broken: '有测试外面冒出来的错' })
      const only = run('only', 'it.' + "only('一', () => undefined)\nit('二', () => { throw new Error('坏') })\n")
      expect(only.code).toBe(1)
      const [marked] = only.items.filter((x: { 结果: string }) => x.结果 === '没过')
      expect(holdReasons(marked, {})).toEqual(['显示或数据不对，不是单纯等太久'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 60000)

  it('重跑命令拿真的 vitest、Playwright 试：正好选中那一项，一直坏的重跑也没过', () => {
    const dir = tmp()
    const real = (kind: string, args: string[], config: string) => {
      const file = path.join(dir, `${kind}-${args.length}-${Math.random()}.json`), extra = withReport(kind, [...args, '--config=' + config], file)
      let code = 0
      const { VITEST: _v, VITEST_POOL_ID: _p, VITEST_WORKER_ID: _w, NODE_ENV: _n, ...env } = process.env
      try { execFileSync('npx', extra.args, { stdio: 'pipe', env: { ...env, ...extra.env } }) } catch (e) { code = (e as { status: number }).status }
      return { code, report: readReport(kind, file, path.resolve('.')) }
    }
    for (const [kind, first, config, count] of [
      ['单测', ['vitest', 'run', 'tests/fixtures/rerun/unit.case.ts'], 'tests/fixtures/rerun/vitest.config.ts', 1],
      ['窗口', ['playwright', 'test'], 'tests/fixtures/rerun/playwright.config.ts', 2]
    ] as const) {
      const all = real(kind, [...first], config)
      expect(all).toMatchObject({ code: 1, report: { broken: '' } })
      const failed = all.report.items.filter((x: { 结果: string }) => x.结果 === '没过')
      expect(failed).toHaveLength(count)
      for (const f of failed) {
        const again = real(kind, rerunCommand(f)[1], config)
        expect(again.code).toBe(1)
        expect(again.report.items.filter((x: { 结果: string }) => x.结果 !== '跳过')).toMatchObject([{ 标题: f.标题, 结果: '没过' }])
        expect(passedAlone(f, again.code, again.report)).toBe(false)
      }
      const fine = all.report.items.find((x: { 结果: string }) => x.结果 === '过')
      const again = real(kind, rerunCommand(fine)[1], config)
      expect(passedAlone(fine, again.code, again.report)).toBe(true)
      expect(passedAlone(failed[0], again.code, again.report)).toBe(false)
    }
  }, 60000)

  it('名单：没清完就不给过；写清查出什么才能划掉；坏了不当成空的', () => {
    const file = path.join(tmp(), '名单.json')
    expect(flakyCommand(file, {})).toBe(0)
    judge(quiet, {}, file, 'a'.repeat(40))
    judge(quiet, {}, file, 'a'.repeat(40))
    const [one, two] = readLedger(file)
    expect(two.原因).toEqual(['30 天内第二次出现'])
    expect(flakyCommand(file, {})).toBe(1)
    expect(() => flakyCommand(file, { clear: one.编号 })).toThrow('--why')
    expect(() => flakyCommand(file, { clear: '没有的', why: 'x' })).toThrow('没有还没查清')
    expect(flakyCommand(file, { clear: one.编号, why: '等得太短，改成等事件' })).toBe(1) // 同名的另一条还在
    expect(flakyCommand(file, { clear: two.编号, why: '同上' })).toBe(0)
    expect(readLedger(file)[0].查清.说明).toBe('等得太短，改成等事件')
    for (const bad of ['{坏', '{}', JSON.stringify([{ ...one, 时间: '昨天' }]), JSON.stringify([{ ...one, 查清: '否' }])]) {
      fs.writeFileSync(file, bad)
      expect(() => flakyCommand(file, {})).toThrow('读不懂')
    }
  })

  it('重跑那几分钟里别的副本划掉一条：两边都留得下', () => {
    const ledger = path.join(tmp(), '名单.json')
    judge({ ...quiet, 标题: '早先那条' }, {}, ledger, 'c'.repeat(40))
    const { 编号 } = readLedger(ledger)[0]
    let done = false
    trial(slow, 1, [true, true, true], { ledger, during: () => { if (!done) flakyCommand(ledger, { clear: 编号, why: '查清了' }); done = true } })
    const rows = readLedger(ledger)
    expect(rows.map((x: { 标题: string }) => x.标题)).toEqual(['早先那条', 'W1 打开文件'])
    expect(rows[0].查清.说明).toBe('查清了')
    // 占着锁的程序已经没了：接过来，不卡住
    fs.writeFileSync(ledger + '.锁', '999999')
    expect(() => judge(quiet, {}, ledger, 'd'.repeat(40))).not.toThrow()
  })
})
