#!/usr/bin/env node
// 选组、解释和执行共用一个计划。历史回放只读 Git 对象，不切换当前副本。
// node scripts/test-tiers.mjs merge --explain --diff <base>...<head>
// npm run test:merge -- --base main --record /path/to/测试结果.json
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { core, groups, groupsForTest, impact } from '../tests/test-groups.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const pack = 'tests/e2e/pack.e2e.ts'
const unique = list => [...new Set(list)].sort()
const listTests = (dir, suffix) => fs.readdirSync(path.join(root, dir), { recursive: true })
  .filter(f => f.endsWith(suffix)).map(f => dir + '/' + f)
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// 文件参数按绝对路径正则匹配。grep 按「项目 文件 用例标题」匹配，避免不同文件的同名编号串组。
// 受影响文件不限制标题，核心只在剩余文件中筛标题，整批只有一次 Playwright 调用。
function playwrightArgs(files, partial) {
  const args = ['playwright', 'test', ...files.map(f => '/' + escape(f) + '$'), '--forbid-only']
  if (Object.keys(partial).length) {
    const selectors = files.map(file => {
      const prefixes = partial[file]
      return escape(file.slice('tests/e2e/'.length)) + ' ' + (prefixes ? '(?:' + prefixes.map(escape).join('|') + ')' : '')
    })
    args.push('--grep', '(?:^| )(?:' + selectors.join('|') + ')')
  }
  return args
}

export function createPlan(mode, changes = [], windows = listTests('tests/e2e', '.e2e.ts'), units = listTests('tests/unit', '.test.ts')) {
  const merge = mode === 'merge'
  const related = mode === 'related'
  const release = mode === 'release'
  const affected = new Set()
  const reasons = []
  const evidence = {}
  const direct = new Set(changes.map(c => c.file))
  let fallback = false
  for (const change of changes) {
    const { file } = change
    if (related && (units.includes(file) || windows.includes(file))) continue
    const { names, risk } = impact(change)
    evidence[file] = risk ?? names
    // 一个窗口文件可能覆盖几种产品能力。仅改用例时跑整个文件，不沿共用关系反向扩组。
    if (windows.includes(file) && !risk) continue
    if (risk) reasons.push(file + ' · ' + risk)
    if (risk && names.length === 0) fallback = true
    for (const name of names) affected.add(name)
  }

  const full = release || (merge && reasons.length > 0)
  const app = mode === 'app' || full
  const needPack = release || mode === 'pack' || affected.has('pack') || direct.has(pack)
  if (needPack && !windows.includes(pack)) throw new Error('找不到打包测试 ' + pack)
  if (app && !windows.some(f => f !== pack)) throw new Error('找不到应用窗口测试')
  const smoke = mode === 'core' || (merge && !full) || (related && fallback)
  const names = [...affected].filter(g => g !== 'pack').sort()
  const files = new Set(windows.filter(f => f === pack ? needPack :
    app || groupsForTest(f).some(g => affected.has(g))))
  const changed = windows.filter(f => direct.has(f) && !files.has(f))
  for (const file of changed) files.add(file)
  const partial = {}
  if (smoke) {
    for (const [stem, prefixes] of Object.entries(core)) {
      const file = 'tests/e2e/' + stem + '.e2e.ts'
      if (!windows.includes(file)) throw new Error('找不到核心窗口测试 ' + file)
      if (!files.has(file)) partial[file] = prefixes
      files.add(file)
    }
  }
  const selected = unique(files)
  const steps = []
  const step = (labels, cmd, ...args) => steps.push({ labels, cmd, args })
  const allUnits = merge || release || (related && (!changes.length || fallback))
  const unitFiles = related && !allUnits ? units.filter(f =>
    direct.has(f) || names.some(name => groups[name].unit.test(path.basename(f, '.test.ts')))).sort() : []
  if (merge || release) step(['typecheck'], 'npm', 'run', 'typecheck')
  if (allUnits) step(['test:unit'], 'npm', 'run', 'test:unit')
  else if (unitFiles.length) step(['related:unit'], 'npx', 'vitest', 'run', ...unitFiles)

  if (selected.length) {
    const labels = app ? ['test:e2e:app'] : [...(smoke ? ['core'] : []), ...names]
    if (needPack) labels.push('test:pack')
    if (changed.length) labels.push(related ? 'related:e2e' : 'changed:e2e')
    step(['build'], 'npx', 'electron-vite', 'build')
    step(labels, 'npx', ...playwrightArgs(selected, partial))
  }
  const info = {
    升级全套: full, 升级原因: release ? ['版本定版'] : reasons,
    应跑组: steps.flatMap(s => s.labels), 窗口文件列表: selected
  }
  if (related) info.单测文件列表 = allUnits ? units.sort() : unitFiles
  return { steps, info, partial, evidence }
}

function run(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' })
  if (result.error) console.error(result.error.message)
  return result.status ?? 1
}

// 先替换掉同路径的旧绿灯。即使中断，未结束的组也不能变成「通过」。
export function execute(plan, { commit, base, record }, runner = run) {
  const start = Date.now()
  const result = {
    提交: commit, 基准: base, ...plan.info, 通过组: [], 失败组: [], 漏跑组: [...plan.info.应跑组],
    退出码: 1, 耗时秒: 0
  }
  function save() {
    if (!record) return
    result.耗时秒 = (Date.now() - start) / 1000
    const temp = record + '.' + process.pid + '.tmp'
    fs.mkdirSync(path.dirname(record), { recursive: true })
    try {
      fs.writeFileSync(temp, JSON.stringify(result, null, 2) + '\n')
      fs.renameSync(temp, record)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
  save()
  for (const { cmd, args, labels } of plan.steps) {
    const code = runner(cmd, args)
    result.漏跑组.splice(0, labels.length)
    // 同一次 Playwright 失败时整批不能作为通过证据。
    if (code !== 0) {
      result.失败组.push(...labels)
      result.退出码 = code
      save()
      return code
    }
    result.通过组.push(...labels)
    save()
  }
  result.退出码 = 0
  save()
  return 0
}

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
const resolveCommit = ref => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
const diff = (...args) => git('diff', '--no-ext-diff', '--no-renames', '--no-textconv', ...args)
function readChange(file, range) {
  const hunks = file.startsWith('src/') || file === 'package.json'
    ? diff('-U0', range, '--', file).split(/^(?=@@ )/m).slice(1) : []
  return { file, hunks }
}

function main([mode, ...args]) {
  const { positionals, values: { base, diff: range, record, explain } } = parseArgs({
    args, allowPositionals: true,
    options: { base: { type: 'string' }, diff: { type: 'string' }, record: { type: 'string' }, explain: { type: 'boolean' } }
  })
  if (!['related', 'core', 'pack', 'app', 'merge', 'release'].includes(mode)) throw new Error('请选择 related / core / pack / app / merge / release')
  if (record && (explain || !['merge', 'release'].includes(mode))) throw new Error('只有实际执行 merge 或 release 才能记录结果')
  if (positionals.length && (mode !== 'related' || range)) throw new Error('只有 related 可直接传文件，不能和 --diff 混用')
  if (base && (mode !== 'merge' || range)) throw new Error('--base 只用于 merge，不能和 --diff 混用')
  if (range && !['merge', 'related'].includes(mode)) throw new Error('--diff 只用于 merge 或 related')
  let commit = resolveCommit('HEAD')
  let baseline = commit
  let changes = []
  let windows
  if (mode === 'merge' || range) {
    const parts = range ? range.split('...') : [base ?? 'main', 'HEAD']
    if (parts.length !== 2 || !parts.every(Boolean)) throw new Error('请用 --diff <base>...<head>')
    const head = resolveCommit(parts[1])
    if (head !== commit) {
      if (mode === 'merge' && !explain) throw new Error('历史提交只允许 --explain，实际门禁必须检查 HEAD')
      if (explain) windows = git('ls-tree', '-rz', '--name-only', head, '--', 'tests/e2e').split('\0').filter(f => f.endsWith('.e2e.ts'))
    }
    commit = head
    baseline = resolveCommit(parts[0])
    const refs = baseline + '...' + head
    changes = diff('--name-only', '-z', refs, '--').split('\0').filter(Boolean).map(file => readChange(file, refs))
  } else if (mode === 'related') {
    changes = positionals.map(input => {
      const file = path.relative(root, path.resolve(input))
      if (file.startsWith('../') || !fs.statSync(path.join(root, file)).isFile()) throw new Error('找不到项目文件 ' + input)
      return readChange(file, 'HEAD')
    })
  }
  const plan = createPlan(mode, changes, windows)
  if (explain) {
    console.log(JSON.stringify({ 提交: commit, 基准: baseline, ...plan.info, 仅跑核心标题: plan.partial,
      改动归属: plan.evidence }, null, 2))
    return 0
  }
  console.log('应跑组', plan.info.应跑组.join(', '), '· 窗口文件', plan.info.窗口文件列表.length)
  if (plan.info.升级全套) console.log('完整回归', plan.info.升级原因.join('、'))
  return execute(plan, { commit, base: baseline, record })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
