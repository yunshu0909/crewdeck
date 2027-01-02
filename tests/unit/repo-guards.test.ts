import { addMemory } from '../../src/main/memory/store'
import { claimDraft, failDraft, offerFirst, decide, pendingPage } from '../../src/main/memory/long-page'
import { blankPage } from '../../src/shared/long-page'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import pkg from '../../package.json'
import { appendEntry } from '../../src/main/conversation/log'
import { checkUnpackagedIsolation } from '../../src/main/paths'
import { SidebarState } from '../../src/main/sidebar'
import { writeBook, type TaskRecord } from '../../src/main/tasks/ledger'
import { actionsFor } from '../../src/renderer/components/sidebarModel'
import {
  BOSS_TODO_LABELS,
  BOSS_TODO_META,
  bossTodoClassName,
  type BossTodoLabel,
  type BossTodoSource,
  type DraftSummary,
  type EmployeeSummary,
  type SidebarAction,
  type SidebarInfo
} from '../../src/shared/types'
import { DeptDesk } from '../../src/renderer/components/departments/desk'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const ROOT = path.resolve(import.meta.dirname, '../..')

export const FROZEN_LARGE_FILES: Record<string, number> = {
  'src/main/relay.ts': 3130,
  'src/main/index.ts': 1544,
  'src/renderer/App.tsx': 1184,
  'src/main/brains/dsh.ts': 1011
}

export const REQUIRED_INVARIANT_ANCHORS: Record<number, readonly string[]> = {
  1: [
    'src/shared/types.ts',
    'src/main/sidebar.ts',
    'src/renderer/components/sidebarModel.ts',
    'src/renderer/components/Sidebar.tsx',
    'tests/unit/repo-guards.test.ts',
    'tests/e2e/api-keys.e2e.ts'
  ],
  2: [
    'src/main/relay.ts',
    'src/main/tasks/ledger.ts',
    'src/main/tasks/progress.ts',
    'tests/unit/progress-tray.test.ts',
    'tests/unit/tasks-restart-finish.test.ts',
    'tests/e2e/progress-tray.e2e.ts'
  ],
  3: [
    'src/main/handoff/build.ts',
    'src/main/continuity/prepare.ts',
    'src/main/tasks/runner.ts',
    'tests/e2e/model-switch-context.e2e.ts',
    'tests/unit/v0102-dispatch-model.test.ts'
  ],
  4: [
    'src/main/tasks/processes.ts',
    'src/main/tasks/runner.ts',
    'tests/unit/task-cleanup-chain.test.ts',
    'tests/unit/task-shutdown-reclaim.test.ts'
  ],
  5: ['src/main/api-keys/mask.ts', 'src/main/tasks/ledger.ts', 'tests/unit/api-keys.test.ts'],
  6: ['src/main/index.ts', 'tests/unit/no-server.test.ts', 'tests/e2e/no-port.e2e.ts']
}

function countPhysicalLines(content: string): number {
  if (content.length === 0) return 0
  const lines = content.split(/\r?\n/)
  return content.endsWith('\n') ? lines.length - 1 : lines.length
}

export function checkLargeFileRatchet(
  files: Record<string, string>,
  baselines: Record<string, number> = FROZEN_LARGE_FILES,
  unlistedLimit = 1000,
  maxLineChars = 320,
  enforceExactRatchet = true
): string[] {
  const problems: string[] = []
  if (enforceExactRatchet) {
    for (const rel of Object.keys(baselines)) {
      if (!(rel in files)) {
        problems.push(`冻结清单中的 ${rel} 已不存在或已改名，请同步更新 FROZEN_LARGE_FILES`)
      }
    }
  }
  for (const [rel, content] of Object.entries(files)) {
    const lines = content.split(/\r?\n/)
    const count = countPhysicalLines(content)
    const cap = baselines[rel]
    if (cap !== undefined) {
      if (count > cap) {
        problems.push(`${rel} 当前 ${count} 行，超出冻结基线 ${cap} 行（请把新增职责拆到独立模块）`)
      } else if (enforceExactRatchet && count < cap) {
        problems.push(`${rel} 已缩短至 ${count} 行（原基线 ${cap} 行），请同步收紧 FROZEN_LARGE_FILES 上限防止回涨`)
      }
      const longest = Math.max(0, ...lines.map((l) => l.length))
      if (longest > maxLineChars) {
        problems.push(`${rel} 存在 ${longest} 字符超长单行（上限 ${maxLineChars}），禁止压缩单行绕过行数冻结`)
      }
    } else if (count > unlistedLimit) {
      problems.push(`${rel} 当前 ${count} 行，首次超过 ${unlistedLimit} 行上限（请按职责拆分，或在确有理由时登记基线）`)
    }
  }
  return problems
}

const FILE_EXT_RE = /\.(?:ts|tsx|js|mjs|cjs|css|html|json|md|m|mm|c|cc|cpp|h|hpp|py|sh)$/i

function cleanCandidateRef(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/#L\d+(?:-L?\d+)?$/i, '')
  if (!trimmed || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return undefined
  if (/^(?:https?|mailto):/i.test(trimmed)) return trimmed
  return trimmed.startsWith('./') ? trimmed.slice(2) : trimmed
}

function extractRepoPathCandidates(markdown: string): string[] {
  const found = new Set<string>()

  // 1. Markdown 链接 [label](target)
  for (const m of markdown.matchAll(/\[[^\]]*\]\(([^)\r\n]+)\)/g)) {
    const c = cleanCandidateRef(m[1]!)
    if (c) found.add(c)
  }

  // 2. 反引号行内引用（含相对路径、空格文件名、目录名拼错的疑似文件路径）
  for (const m of markdown.matchAll(/`([^`\r\n]+)`/g)) {
    const span = m[1]!.trim()
    if (!span || span.startsWith('~/') || span.startsWith('npm ') || span.startsWith('cp ') || span.startsWith('!')) {
      continue
    }
    if (span.includes('=')) continue
    // 含紧邻斜杠的路径（排除 "A / B" 这种两侧带空格的并列写法）或带常见代码/文档扩展名
    if (span.startsWith('./') || span.startsWith('../') || /\S\/\S/.test(span) || FILE_EXT_RE.test(span)) {
      const c = cleanCandidateRef(span.replace(/\/+$/, ''))
      if (c) found.add(c)
    }
  }

  // 3. 反引号与 Markdown 链接之外的裸文本路径（如 src/missing.ts、./src/foo.ts、scr/main/foo.ts）
  const stripped = markdown
    .replace(/`[^`\r\n]+`/g, ' ')
    .replace(/\[[^\]]*\]\([^)\r\n]+\)/g, ' ')
  const plainRe =
    /(?:^|[\s（(，、：:;；])((?:\.\.?\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]+)?)/gm
  for (const m of stripped.matchAll(plainRe)) {
    const token = m[1]!
    // 排除自然语言斜杠词（如 Electron/React、TS/TSX/CSS、换大脑/模型、对话/日志/报错）
    if (
      token.startsWith('./') ||
      token.startsWith('../') ||
      /^(?:src|tests|scripts|scr|test|script)\//i.test(token) ||
      FILE_EXT_RE.test(token)
    ) {
      const c = cleanCandidateRef(token.replace(/\/+$/, ''))
      if (c) found.add(c)
    }
  }

  return [...found]
}

export function validateRepoMapContent(agents: string, claude: string, rootDir: string): string[] {
  const problems: string[] = []
  if (agents !== claude) {
    problems.push('code/AGENTS.md 与 code/CLAUDE.md 内容不一致')
  }
  const lineCount = countPhysicalLines(agents)
  if (lineCount > 60) {
    problems.push(`code/AGENTS.md 当前 ${lineCount} 行，超过 60 行一屏半上限`)
  }
  if (!agents.includes('## 5. 核心不变量与汇聚点')) {
    problems.push('code/AGENTS.md 缺少「## 5. 核心不变量与汇聚点」章节')
  }

  const refs = extractRepoPathCandidates(agents)
  if (refs.length < 15) {
    problems.push('code/AGENTS.md 引用的真实代码与守护测试路径过少')
  }
  for (const rel of refs) {
    if (/^(?:https?|file):/i.test(rel) || rel.startsWith('..') || path.isAbsolute(rel)) {
      problems.push(`code/AGENTS.md 含有越界或外部协议路径引用：${rel}`)
      continue
    }
    if (!fs.existsSync(path.join(rootDir, rel))) {
      problems.push(`code/AGENTS.md 引用了不存在的仓内路径：${rel}`)
    }
  }

  // 逐条核对 6 条核心不变量必须保留的源码与守护测试锚点
  const invSection = agents.split('## 5. 核心不变量与汇聚点')[1]?.split(/^## /m)[0] ?? ''
  for (const [numStr, anchors] of Object.entries(REQUIRED_INVARIANT_ANCHORS)) {
    const num = Number(numStr)
    const lineMatch = invSection.match(new RegExp(`^${num}\\.\\s+(.+)$`, 'm'))
    if (!lineMatch) {
      problems.push(`code/AGENTS.md 核心不变量缺少第 ${num} 条`)
      continue
    }
    const lineText = lineMatch[1]!
    for (const anchor of anchors) {
      if (!lineText.includes(`\`${anchor}\``)) {
        problems.push(`code/AGENTS.md 核心不变量第 ${num} 条缺少必留锚点 \`${anchor}\``)
      }
    }
  }
  return problems
}

export function validateRepoMap(rootDir: string): string[] {
  const agentsPath = path.join(rootDir, 'AGENTS.md')
  const claudePath = path.join(rootDir, 'CLAUDE.md')
  if (!fs.existsSync(agentsPath)) return ['缺少代码仓根目录 AGENTS.md']
  if (!fs.existsSync(claudePath)) return ['缺少代码仓根目录 CLAUDE.md']
  return validateRepoMapContent(
    fs.readFileSync(agentsPath, 'utf8'),
    fs.readFileSync(claudePath, 'utf8'),
    rootDir
  )
}

describe('代码仓根目录活地图与日常快检入口', () => {
  it('code/AGENTS.md 与 code/CLAUDE.md 逐字一致、≤60 行、6 条不变量锚点齐全且所有路径真实存在', () => {
    expect(validateRepoMap(ROOT)).toEqual([])

    const realMap = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8')
    const assertMapFails = (mutated: string, needle?: string) => {
      const errs = validateRepoMapContent(mutated, mutated, ROOT)
      expect(errs.length).toBeGreaterThan(0)
      if (needle) expect(errs.some((e) => e.includes(needle))).toBe(true)
    }

    // 反向校验：基于完整真实地图逐项制造 8 类错误，均须被 validateRepoMapContent 检出
    assertMapFails(realMap + '\n- `./src/main/not-exist.ts`\n', 'src/main/not-exist.ts')
    assertMapFails(realMap.replace('`src/main/paths.ts`', '`scr/main/paths.ts`'), 'scr/main/paths.ts')
    assertMapFails(realMap + '\n- 裸文本路径 src/main/plain-missing.ts\n', 'src/main/plain-missing.ts')
    assertMapFails(realMap + '\n- [坏链接](src/main/link-missing.ts)\n', 'src/main/link-missing.ts')
    assertMapFails(realMap + '\n- `src/main/bad space file.ts`\n', 'src/main/bad space file.ts')
    assertMapFails(realMap.replace('、`tests/e2e/no-port.e2e.ts`', ''), 'tests/e2e/no-port.e2e.ts')
    assertMapFails(realMap + '\n'.repeat(35), '超过 60 行')
    expect(validateRepoMapContent(realMap, realMap + '\n', ROOT)).toContain(
      'code/AGENTS.md 与 code/CLAUDE.md 内容不一致'
    )
  })

  it('package.json 提供串联类型检查与仓库守护单测的 check:quick 命令', () => {
    expect((pkg.scripts as Record<string, string>)['check:quick']).toContain('typecheck')
    expect((pkg.scripts as Record<string, string>)['check:quick']).toContain('repo-guards.test.ts')
  })
})

describe('要老板处理的事项种类集中登记与真实生产/消退/组件呈现守护', () => {
  it('BOSS_TODO_LABELS 每一种待办均核对独立来源、真实出现与消退及 Sidebar 组件真实 DOM 样式', async () => {
    const g = globalThis as Record<string, unknown>
    if (!g.window) g.window = { crewdeck: {} }
    const { Sidebar } = await import('../../src/renderer/components/Sidebar')

    const baseRelay = {
      keyCard: () => undefined,
      pendingCards: () => [] as string[],
      status: () => '空闲' as const,
      questionSeq: (): number | undefined => undefined
    }
    const neutralEmp: EmployeeSummary = {
      id: '甲',
      名字: '甲',
      头衔: '',
      颜色: '',
      问题: [],
      核对: { 状态: '一致' },
      状态: '空闲'
    }
    const makeTask = (changes: Partial<TaskRecord>): TaskRecord => ({
      编号: 1,
      UUID: '00000000-0000-4000-8000-000000000001',
      标题: '测试后台活',
      方式: '只读',
      交代: '',
      子轮: 1,
      已交给: 1,
      顺序: 1,
      状态: '在做',
      ...changes
    })

    type ScenarioState = {
      emps: EmployeeSummary[]
      details: Record<string, SidebarInfo>
      drafts: DraftSummary[]
    }

    // 穷尽行为表：每项独立声明期望来源与渲染类名，不能与 BOSS_TODO_META 自循环比对
    const scenarios: Record<
      BossTodoLabel,
      {
        expectedSource: BossTodoSource
        expectedClass: 'todo-kind ask' | 'todo-kind'
        build: () => { active: ScenarioState; resolved: ScenarioState }
      }
    > = {
      回答: {
        expectedSource: 'main/sidebar.ts',
        expectedClass: 'todo-kind ask',
        build: () => {
          const place = tempPlace()
          const dir = writeEmployee(place.root, '甲', goodConfig())
          const entry = appendEntry(dir, '员工', '请问选 A 还是 B？')
          const state = new SidebarState(place, () => false)
          const activeInfo = state.read('甲', { ...baseRelay, questionSeq: () => entry.序号 })
          const resolvedInfo = state.read('甲', { ...baseRelay, questionSeq: () => undefined })
          return {
            active: { emps: [neutralEmp], details: { 甲: activeInfo }, drafts: [] },
            resolved: { emps: [neutralEmp], details: { 甲: resolvedInfo }, drafts: [] }
          }
        }
      },
      验收: {
        expectedSource: 'main/sidebar.ts',
        expectedClass: 'todo-kind',
        build: () => {
          const place = tempPlace()
          const dir = writeEmployee(place.root, '甲', goodConfig())
          const page = path.join(place.root, '验收页.html')
          fs.writeFileSync(page, '<!doctype html><title>ok</title>')
          writeBook(dir, {
            版本: 1,
            内部已接: 0,
            已纠正: false,
            活: [makeTask({ 状态: '做完', 验收页: page, 结束: new Date().toISOString() })]
          })
          let opened = false
          const state = new SidebarState(place, (p) => p === page && opened)
          const activeInfo = state.read('甲', baseRelay)
          opened = true
          const resolvedInfo = state.read('甲', baseRelay)
          return {
            active: { emps: [neutralEmp], details: { 甲: activeInfo }, drafts: [] },
            resolved: { emps: [neutralEmp], details: { 甲: resolvedInfo }, drafts: [] }
          }
        }
      },
      重新整理: {
        expectedSource: 'main/sidebar.ts',
        expectedClass: 'todo-kind',
        build: () => {
          const place = tempPlace()
          const dir = writeEmployee(place.root, '甲', goodConfig())
          addMemory(dir, '整-07 旧档')
          const state = new SidebarState(place, () => false)
          claimDraft(place.state, dir, false)
          failDraft(place.state, dir, '演练超时', true)
          const active = state.read('甲', baseRelay)
          expect(active.actions[0]?.longPage).toBe(true)
          claimDraft(place.state, dir, true)
          return {
            active: { emps: [neutralEmp], details: { 甲: active }, drafts: [] },
            resolved: { emps: [neutralEmp], details: { 甲: state.read('甲', baseRelay) }, drafts: [] }
          }
        }
      },
      看一眼长期页: {
        expectedSource: 'main/sidebar.ts',
        expectedClass: 'todo-kind',
        build: () => {
          const place = tempPlace()
          const dir = writeEmployee(place.root, '甲', goodConfig())
          const state = new SidebarState(place, () => false)
          offerFirst(place.state, dir, blankPage, 1)
          const activeInfo = state.read('甲', baseRelay)
          decide(place.state, dir, pendingPage(place.state, dir)!.id, false)
          return {
            active: { emps: [neutralEmp], details: { 甲: activeInfo }, drafts: [] },
            resolved: { emps: [neutralEmp], details: { 甲: state.read('甲', baseRelay) }, drafts: [] }
          }
        }
      },
      存密钥: {
        expectedSource: 'main/sidebar.ts',
        expectedClass: 'todo-kind',
        build: () => {
          const place = tempPlace()
          writeEmployee(place.root, '甲', goodConfig())
          const state = new SidebarState(place, () => false)
          const activeInfo = state.read('甲', {
            ...baseRelay,
            keyCard: () => ({ id: '甲', card: 'k1', name: '搜索密钥', variable: 'BRAVE_API_KEY' })
          })
          const resolvedInfo = state.read('甲', baseRelay)
          return {
            active: { emps: [neutralEmp], details: { 甲: activeInfo }, drafts: [] },
            resolved: { emps: [neutralEmp], details: { 甲: resolvedInfo }, drafts: [] }
          }
        }
      },
      删除: {
        expectedSource: 'main/sidebar.ts',
        expectedClass: 'todo-kind ask',
        build: () => {
          const place = tempPlace()
          writeEmployee(place.root, '甲', goodConfig())
          let waiting = true
          const state = new SidebarState(place, () => false, () => waiting ? [{ label: '删除', text: '乙员工', at: 1 }] : [])
          const activeInfo = state.read('甲', baseRelay)
          waiting = false
          return {
            active: { emps: [neutralEmp], details: { 甲: activeInfo }, drafts: [] },
            resolved: { emps: [neutralEmp], details: { 甲: state.read('甲', baseRelay) }, drafts: [] }
          }
        }
      },
      找回: {
        expectedSource: 'main/sidebar.ts',
        expectedClass: 'todo-kind ask',
        build: () => {
          const place = tempPlace()
          writeEmployee(place.root, '甲', goodConfig())
          let waiting = true
          const state = new SidebarState(place, () => false, () => waiting ? [{ label: '找回', text: '乙员工', at: 1 }] : [])
          const activeInfo = state.read('甲', baseRelay)
          waiting = false
          return {
            active: { emps: [neutralEmp], details: { 甲: activeInfo }, drafts: [] },
            resolved: { emps: [neutralEmp], details: { 甲: state.read('甲', baseRelay) }, drafts: [] }
          }
        }
      },
      看一眼: {
        expectedSource: 'renderer/components/sidebarModel.ts',
        expectedClass: 'todo-kind',
        build: () => {
          const changedEmp: EmployeeSummary = {
            ...neutralEmp,
            核对: { 状态: '新来的', 文件: ['我是谁.md'] }
          }
          return {
            active: { emps: [changedEmp], details: {}, drafts: [] },
            resolved: { emps: [neutralEmp], details: {}, drafts: [] }
          }
        }
      },
      入职: {
        expectedSource: 'renderer/components/sidebarModel.ts',
        expectedClass: 'todo-kind',
        build: () => {
          const chief: EmployeeSummary = { ...neutralEmp, 总管: true }
          const draft: DraftSummary = {
            id: 'd1',
            名字: '新员工',
            头衔: '设计',
            我是谁: '',
            方法: [],
            设置原文: '',
            凭据: 'c1',
            问题: [],
            出卡: true
          }
          return {
            active: { emps: [chief], details: {}, drafts: [draft] },
            resolved: { emps: [chief], details: {}, drafts: [] }
          }
        }
      }
    }

    const renderSidebar = (st: ScenarioState) =>
      renderToStaticMarkup(
        createElement(Sidebar, {
          emps: st.emps,
          drafts: st.drafts,
          sidebarInfo: st.details,
          desk: new DeptDesk({} as never, () => undefined),
          onFind: () => undefined,
          onSelect: () => undefined,
          onAction: () => undefined
        })
      )

    for (const label of BOSS_TODO_LABELS) {
      const meta = BOSS_TODO_META[label]
      const spec = scenarios[label]
      expect(meta).toBeDefined()
      // 1. 元数据声明的来源必须与场景独立声明的真实来源一致
      expect(meta.source).toBe(spec.expectedSource)
      expect(bossTodoClassName(label)).toBe(spec.expectedClass)

      const { active, resolved } = spec.build()
      // 2. 反向核对来源隔离：main/sidebar.ts 来源必然出现在 details.actions 且抽掉 details 后归零；
      //    renderer/components/sidebarModel.ts 来源则在 details 为空对象时直接由 actionsFor 产出
      if (spec.expectedSource === 'main/sidebar.ts') {
        const directMainLabels = Object.values(active.details).flatMap((d) => d.actions.map((a) => a.label))
        expect(directMainLabels).toEqual([label])
        expect(actionsFor(active.emps, {}, active.drafts)).toEqual([])
      } else {
        expect(active.details).toEqual({})
      }

      expect(actionsFor(active.emps, active.details, active.drafts).map((a) => a.label)).toEqual([label])
      expect(actionsFor(resolved.emps, resolved.details, resolved.drafts).filter((a) => a.label === label)).toEqual([])

      // 3. 真实渲染 <Sidebar /> 组件，校验 DOM 输出的精确标签类名与文字，以及消退后回到「没有」
      const activeHtml = renderSidebar(active)
      expect(activeHtml).toContain(`<span class="${spec.expectedClass}">${label}</span>`)
      const resolvedHtml = renderSidebar(resolved)
      expect(resolvedHtml).not.toContain(`>${label}</span>`)
      expect(resolvedHtml).toContain('todo-empty')
    }
  })
})

describe('未打包开发模式隔离防呆（防副本裸跑污染真员工数据）', () => {
  it('覆盖软链未建子目录、大小写变体未建子目录、两目录对调、..backup 子目录与同目录互斥', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-iso-guard-'))
    try {
      const fakeHome = path.join(tmpRoot, 'UserHome')
      const realDocs = path.join(fakeHome, 'Documents', 'Crewdeck')
      const realState = path.join(fakeHome, 'Library', 'Application Support', 'Crewdeck')
      const isoA = path.join(tmpRoot, 'iso-home')
      const isoB = path.join(tmpRoot, 'iso-state')
      fs.mkdirSync(realDocs, { recursive: true })
      fs.mkdirSync(realState, { recursive: true })

      const linkToRealDocs = path.join(tmpRoot, 'link-docs')
      const linkToRealState = path.join(tmpRoot, 'link-state')
      fs.symlinkSync(realDocs, linkToRealDocs)
      fs.symlinkSync(realState, linkToRealState)

      // 1. 未设、只设其一、空串、纯空格 -> 拦
      expect(checkUnpackagedIsolation({ isPackaged: false, env: {}, home: fakeHome })).toMatch(
        /CREWDECK_HOME.*CREWDECK_STATE/
      )
      expect(
        checkUnpackagedIsolation({ isPackaged: false, env: { CREWDECK_HOME: isoA }, home: fakeHome })
      ).toBeTruthy()
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: '   ', CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toBeTruthy()

      // 2. 普通 ~/ 真实目录、相对路径指向真实目录 -> 拦
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: '~/Documents/Crewdeck', CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)
      const relToReal = path.relative(process.cwd(), realDocs)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: relToReal, CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)

      // 3. 软链及软链下尚未创建的子目录 -> 拦
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: linkToRealDocs, CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: path.join(linkToRealDocs, 'not-yet-created', 'deep'), CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: isoA, CREWDECK_STATE: path.join(linkToRealState, 'uncreated-sub') },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)

      // 4. 大小写变体及大小写变体下尚未创建的子目录 -> 拦（macOS / Windows）
      if (process.platform === 'darwin' || process.platform === 'win32') {
        expect(
          checkUnpackagedIsolation({
            isPackaged: false,
            env: { CREWDECK_HOME: '~/documents/crewdeck/uncreated-child', CREWDECK_STATE: isoB },
            home: fakeHome
          })
        ).toMatch(/真实目录|真数据/)
        expect(
          checkUnpackagedIsolation({
            isPackaged: false,
            env: {
              CREWDECK_HOME: isoA,
              CREWDECK_STATE: path.join(fakeHome, 'library', 'application support', 'crewdeck', 'uncreated')
            },
            home: fakeHome
          })
        ).toMatch(/真实目录|真数据/)
      }

      // 5. 两个真实目录对调，或状态目录单独指向真实员工目录 -> 拦
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: realState, CREWDECK_STATE: realDocs },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: isoA, CREWDECK_STATE: realDocs },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)

      // 6. 真实目录下名为 ..backup 的子目录，或把隔离目录设成包含真实目录的上级家目录 -> 拦
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: path.join(realDocs, '..backup'), CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: fakeHome, CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/真实目录|真数据/)

      // 7. 两个隔离变量指向同一目录或互相嵌套 -> 拦
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: isoA, CREWDECK_STATE: isoA },
          home: fakeHome
        })
      ).toMatch(/彼此独立/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: isoA, CREWDECK_STATE: path.join(isoA, 'nested-state') },
          home: fakeHome
        })
      ).toMatch(/彼此独立/)

      // 8. 断链、循环软链（ELOOP）、普通文件冒充目录，以及默认真实目录本身是指向未建目标的断链 -> 一律拒绝启动
      const danglingTarget = path.join(tmpRoot, 'dangling-target-not-created')
      const danglingLink = path.join(tmpRoot, 'dangling-link')
      fs.symlinkSync(danglingTarget, danglingLink)
      const loopA = path.join(tmpRoot, 'loop-a')
      const loopB = path.join(tmpRoot, 'loop-b')
      fs.symlinkSync(loopB, loopA)
      fs.symlinkSync(loopA, loopB)
      const regularFile = path.join(tmpRoot, 'plain-file.txt')
      fs.writeFileSync(regularFile, 'x')

      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: danglingLink, CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/无法可靠校验/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: path.join(danglingLink, 'sub'), CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/无法可靠校验/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: loopA, CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/无法可靠校验/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: path.join(loopA, 'child'), CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/无法可靠校验/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: regularFile, CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/无法可靠校验/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: path.join(regularFile, 'child'), CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toMatch(/无法可靠校验/)

      // 模拟用户真实默认目录 ~/Documents/Crewdeck 是指向尚未创建目标的软链，同时把 CREWDECK_HOME 指向同一未建目标 -> 拦
      const symlinkHome = path.join(tmpRoot, 'SymlinkUserHome')
      fs.mkdirSync(path.join(symlinkHome, 'Documents'), { recursive: true })
      fs.mkdirSync(path.join(symlinkHome, 'Library', 'Application Support', 'Crewdeck'), { recursive: true })
      const sharedFutureTarget = path.join(tmpRoot, 'future-shared-crewdeck')
      fs.symlinkSync(sharedFutureTarget, path.join(symlinkHome, 'Documents', 'Crewdeck'))
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: sharedFutureTarget, CREWDECK_STATE: isoB },
          home: symlinkHome
        })
      ).toMatch(/无法可靠校验/)

      // 9. 测试模式下即便传 CREWDECK_ALLOW_REAL_DATA=1 仍拦截
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_TEST: '1', CREWDECK_ALLOW_REAL_DATA: '1' },
          home: fakeHome
        })
      ).toBeTruthy()

      // 10. 系统账户家目录独立保护与查询失败闭锁（模拟不传 opts.home 的真实入口 index.ts:157）
      const sysAccountHome = path.join(tmpRoot, 'SysAccountHome')
      const sysDocs = path.join(sysAccountHome, 'Documents', 'Crewdeck')
      const sysState = path.join(sysAccountHome, 'Library', 'Application Support', 'Crewdeck')
      fs.mkdirSync(sysDocs, { recursive: true })
      fs.mkdirSync(sysState, { recursive: true })
      const nestedFakeHome = path.join(isoB, '假CLI', 'home')
      fs.mkdirSync(nestedFakeHome, { recursive: true })

      // 环境 HOME 已切到临时目录，但 CREWDECK_HOME / CREWDECK_STATE 偷指系统账户真实默认目录 -> 拦
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { HOME: nestedFakeHome, CREWDECK_TEST: '1', CREWDECK_HOME: sysDocs, CREWDECK_STATE: isoB },
          systemHome: () => sysAccountHome
        })
      ).toMatch(/真实目录|真数据/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { HOME: nestedFakeHome, CREWDECK_TEST: '1', CREWDECK_HOME: isoA, CREWDECK_STATE: sysState },
          systemHome: () => sysAccountHome
        })
      ).toMatch(/真实目录|真数据/)

      // 系统账户查询抛错或返回空值 -> 拒绝启动（退出码 2 文案），绝不退回仅靠环境 HOME 放行
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { HOME: nestedFakeHome, CREWDECK_TEST: '1', CREWDECK_HOME: isoA, CREWDECK_STATE: isoB },
          systemHome: () => {
            throw new Error('account service unavailable')
          }
        })
      ).toMatch(/无法可靠获取系统账户家目录/)
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { HOME: nestedFakeHome, CREWDECK_TEST: '1', CREWDECK_HOME: isoA, CREWDECK_STATE: isoB },
          systemHome: () => '   '
        })
      ).toMatch(/无法可靠获取系统账户家目录/)

      // 11. 合法场景：不传 opts.home 时测试把环境 HOME 建在临时状态子目录内、两个彼此独立临时目录、非测试显式授权、正式打包非测试模式 -> 放行
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { HOME: nestedFakeHome, CREWDECK_TEST: '1', CREWDECK_HOME: isoA, CREWDECK_STATE: isoB },
          systemHome: () => sysAccountHome
        })
      ).toBeUndefined()
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_TEST: '1', CREWDECK_HOME: isoA, CREWDECK_STATE: isoB },
          home: nestedFakeHome,
          systemHome: () => sysAccountHome
        })
      ).toBeUndefined()
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_HOME: isoA, CREWDECK_STATE: isoB },
          home: fakeHome
        })
      ).toBeUndefined()
      expect(
        checkUnpackagedIsolation({
          isPackaged: false,
          env: { CREWDECK_ALLOW_REAL_DATA: '1' },
          home: fakeHome
        })
      ).toBeUndefined()
      expect(checkUnpackagedIsolation({ isPackaged: true, env: {}, home: fakeHome })).toBeUndefined()
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})

describe('4 个超大文件棘轮冻结与 src/ 全类型千行防呆（2A）', () => {
  it('扫描 src/ 下全部源码文件，精确锁死 4 个冻结文件当前行数且拦截任一文件 +1 行或非 TS 千行新文件', () => {
    const files: Record<string, string> = {}
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile()) {
          const rel = path.relative(ROOT, full).replace(/\\/g, '/')
          files[rel] = fs.readFileSync(full, 'utf8')
        }
      }
    }
    walk(path.join(ROOT, 'src'))

    // 确认原生 Objective-C / Objective-C++ 与 HTML 入口文件均已被纳入扫描范围
    expect(files['src/main/native/api-keys.m']).toBeDefined()
    expect(files['src/main/native/notification-permission.mm']).toBeDefined()
    expect(files['src/renderer/index.html']).toBeDefined()
    expect(checkLargeFileRatchet(files)).toEqual([])

    // 4 个冻结文件各自再多加 1 行均立即报红；缩短但未收紧基线也提醒收紧
    for (const [frozenPath, exactCap] of Object.entries(FROZEN_LARGE_FILES)) {
      expect(
        checkLargeFileRatchet({ ...files, [frozenPath]: 'line\n'.repeat(exactCap + 1) })
      ).toHaveLength(1)
      expect(
        checkLargeFileRatchet({ ...files, [frozenPath]: 'line\n'.repeat(exactCap - 1) })
      ).toHaveLength(1)
    }

    // 超长压缩单行（>320 字符）与非 TS 源码文件（如 .m / .html）超过 1,000 行均立即报红
    expect(
      checkLargeFileRatchet(
        { 'src/main/relay.ts': 'x'.repeat(321) + '\n' },
        { 'src/main/relay.ts': 1 }
      )
    ).toHaveLength(1)
    expect(
      checkLargeFileRatchet({ 'src/main/native/giant-helper.m': 'int x = 1;\n'.repeat(1001) }, {})
    ).toHaveLength(1)
    expect(
      checkLargeFileRatchet({ 'src/renderer/giant-page.html': '<div>x</div>\n'.repeat(1001) }, {})
    ).toHaveLength(1)
  })
})
