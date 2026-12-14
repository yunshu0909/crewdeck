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
      'test:release': 'node scripts/test-tiers.mjs release'
    })
  })
})

// 入口和登记表是直接给 Node 跑的 ES 模块，和真正的命令共用一套选组。
const load = createRequire(import.meta.url)
const { groups, groupsForTest, core } = load('../test-groups.mjs')
const { createPlan, execute } = load('../../scripts/test-tiers.mjs')
const windows = fs.readdirSync('tests/e2e', { recursive: true, encoding: 'utf8' })
  .filter(f => f.endsWith('.e2e.ts')).map(f => 'tests/e2e/' + f).sort()
const pack = 'tests/e2e/pack.e2e.ts'

const merge = (file: string, ...hunks: string[]) => createPlan('merge', [{ file, hunks }])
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
    expect(createPlan('merge', [{ file }], [...windows, file]).info.窗口文件列表).toContain(file)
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
  it('单模块并上核心，只构建一次、只调一次窗口测试，组内整文件优先', () => {
    const plan = merge('src/renderer/components/Sidebar.tsx')
    expect(plan.info.应跑组).toEqual(['typecheck', 'test:unit', 'build', 'core', 'sidebar'])
    expect(stepNames(plan)).toEqual(['npm run typecheck', 'npm run test:unit', 'npx electron-vite build', 'npx playwright test'])
    const files = plan.info.窗口文件列表
    expect(files).toEqual([...new Set(files)].sort())
    expect(files).toContain('tests/e2e/v0944-drag-order.e2e.ts')
    expect(files).not.toContain(pack)
    expect(grep(plan).test('v0944-drag-order.e2e.ts V2 总管拖不动')).toBe(true)
    expect(grep(plan).test('window.e2e.ts E2 对话')).toBe(true)
    expect(grep(plan).test('brain.e2e.ts V30 其它')).toBe(false)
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
    const { info } = merge(file, hunk)
    expect(info.升级原因).toEqual([])
    expect(info.应跑组).toEqual(['typecheck', 'test:unit', 'build', 'core', group])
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
    const plan = merge('src/renderer/components/BrainBadge.tsx')
    expect(plan.info.升级全套).toBe(false)
    expect(grep(plan).test('drop-zcode.e2e.ts E1 老员工')).toBe(true)
    expect(grep(plan).test('window.e2e.ts E2 对话')).toBe(true)
  })

  it('共享用例的改动整文件必跑，不把使用同一测试文件的其他能力都算成产品变化', () => {
    const plan = createPlan('merge', [
      { file: 'src/main/brains/access.ts' },
      { file: 'tests/e2e/brain-access.e2e.ts' },
      { file: 'tests/e2e/window.e2e.ts' }
    ])
    expect(plan.info.应跑组).toEqual(['typecheck', 'test:unit', 'build', 'core', 'access', 'changed:e2e'])
    expect(grep(plan).test('window.e2e.ts R11 窄窗口')).toBe(true)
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
    expect(info.应跑组).toEqual(['typecheck', 'test:unit', 'build', 'core'])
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
    for (const failAt of [-1, 1, 3]) {
      let calls = 0
      const code = execute(plan, { commit, base, record }, () => calls++ === failAt ? 7 : 0)
      expect(code).toBe(failAt < 0 ? 0 : 7)
      expect(calls).toBe(failAt < 0 ? 4 : failAt + 1)
      expect(read()).toEqual({
        提交: commit, 基准: base, 升级全套: mode === 'release', 升级原因: plan.info.升级原因,
        应跑组: required, 通过组: failAt < 0 ? required : required.slice(0, failAt),
        失败组: failAt < 0 ? [] : failAt === 1 ? ['test:unit'] : required.slice(3),
        漏跑组: failAt === 1 ? required.slice(2) : [], 窗口文件列表: plan.info.窗口文件列表,
        退出码: code, 耗时秒: expect.any(Number)
      })
    }
  })
})
