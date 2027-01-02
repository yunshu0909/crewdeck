#!/usr/bin/env node
// 选组、解释和执行共用一个计划。历史回放只读 Git 对象，不切换当前副本。
// node scripts/test-tiers.mjs merge --explain --diff <base>...<head>
// 合并前的完整测试一律从 排队跑.py --完整 进来：它查审核结论、占名额，并用 TEST_LANES 告诉这里窗口测试分几路。
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { alone, core, groups, groupsForTest, impact } from '../tests/test-groups.mjs'
import { flakyCommand, judge, ledgerPath, passedAlone, readReport, RERUNS, rerunCommand, TOO_MANY, withReport } from './test-flaky.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const pack = 'tests/e2e/pack.e2e.ts'
const unique = list => [...new Set(list)].sort()
const listTests = (dir, suffix) => fs.readdirSync(path.join(root, dir), { recursive: true })
  .filter(f => f.endsWith(suffix)).map(f => dir + '/' + f)
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// 文件参数按绝对路径正则匹配。grep 按「项目 文件 用例标题」匹配，避免不同文件的同名编号串组。
// 受影响文件不限制标题，核心只在剩余文件中筛标题；完整测试另把 alone 那几份分出来最后单独跑。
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
  const unknown = []
  // 只改了文档或单测本身：窗口里看得到的东西没变，不用开窗口
  let light = true
  for (const change of changes) {
    const { file } = change
    if (related && (units.includes(file) || windows.includes(file))) continue
    // 单测文件本身：全部单测本来就跑，不牵连窗口
    if (merge && units.includes(file)) { evidence[file] = []; continue }
    const { names, risk } = impact(change)
    evidence[file] = risk ?? names
    if (risk || names.length || windows.includes(file)) light = false
    // 一个窗口文件可能覆盖几种产品能力。仅改用例时跑整个文件，不沿共用关系反向扩组。
    if (windows.includes(file) && !risk) continue
    if (risk) reasons.push(file + ' · ' + risk)
    if (risk && names.length === 0) { fallback = true; unknown.push(file) }
    for (const name of names) affected.add(name)
  }

  const full = release || (merge && !light)
  const app = mode === 'app' || full
  const needPack = release || mode === 'pack' || affected.has('pack') || direct.has(pack)
  if (needPack && !windows.includes(pack)) throw new Error('找不到打包测试 ' + pack)
  if (app && !windows.some(f => f !== pack)) throw new Error('找不到应用窗口测试')
  const smoke = mode === 'core' || (related && fallback)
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
    const single = full ? selected.filter(f => alone.some(stem => f === 'tests/e2e/' + stem + '.e2e.ts')) : []
    if (needPack && !single.includes(pack)) labels.push('test:pack')
    if (changed.length) labels.push(related ? 'related:e2e' : 'changed:e2e')
    step(['build'], 'npx', 'electron-vite', 'build')
    const windowStep = (names, list) => {
      step(names, 'npx', ...playwrightArgs(list, partial))
      Object.assign(steps.at(-1), { files: list, single: list === single })
    }
    windowStep(labels, selected.filter(f => !single.includes(f)))
    if (single.length) windowStep(['test:e2e:alone', ...(single.includes(pack) ? ['test:pack'] : [])], single)
  }
  const info = {
    升级全套: full, 升级原因: release ? ['版本定版'] : full && !reasons.length ? ['合并前完整测一次'] : reasons,
    应跑组: steps.flatMap(s => s.labels), 窗口文件列表: selected
  }
  if (related) info.单测文件列表 = allUnits ? units.sort() : unitFiles
  const expect = { 单测: allUnits ? units : unitFiles }
  return { steps, info, partial, evidence, scope: { names: [...affected], changed: [...direct], unknown: release ? ['这一版攒的全部改动'] : unknown }, expect }
}

function run(cmd, args, env = {}) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
  if (result.error) console.error(result.error.message)
  return result.signal ? 128 + os.constants.signals[result.signal] : result.status ?? 1
}

/** 窗口测试最多分几路。排队跑.py 也读这一行，定这份代码宽裕时给几路（没有这一行的旧代码给 2）；电脑忙时都给 1。 */
export const MAX_LANES = 4
export function lanesFrom(given = '1') {
  const lanes = /^\d$/.test(given) ? Number(given) : 0
  if (lanes < 1 || lanes > MAX_LANES) throw new Error('TEST_LANES 只能是 1 到 ' + MAX_LANES)
  return lanes
}

const kindOf = ({ args }) => args[0] === 'playwright' ? '窗口' : args.includes('test:unit') ? '单测' : undefined

/** 跑一步并核对报告。返回 { code, items, 说明 }：退出码是 0，报告却缺了、断了、少了文件，也不算过。 */
function runStep(step, kind, { file, lanes, expect, root: at }, runner) {
  const extra = withReport(kind, kind === '窗口' ? [...step.args, '--workers=' + lanes] : [...step.args, '--', '--allowOnly=false'], file)
  const code = runner(step.cmd, extra.args, extra.env)
  const report = readReport(kind, file, at)
  const lost = expect.filter(f => !report.files.includes(f))
  const broken = report.broken || (lost.length ? '这些文件没跑到：' + lost.slice(0, 5).join('、') : '')
  if (code === 0 && broken) return { code: 5, items: report.items, broken }
  return { code, items: report.items, broken }
}

/** 没过的单独重跑 3 遍，判放不放行，记进名单。返回这一步最后算不算过。 */
function recheck({ code, items, broken }, { scope, ledger, commit, temp }, runner, notes) {
  const failed = items.filter(x => x.结果 === '没过')
  // 只有「跑完了、就是有几项没过」（退出码 1）才值得重跑；被打断、报告不能信、一下子没过很多的都不算偶尔
  if (code !== 1 || broken || !failed.length || failed.length > TOO_MANY) return false
  let pass = true
  for (const [n, f] of failed.entries()) {
    console.log(`\n没过：${f.文件} · ${f.标题}。单独重跑 ${RERUNS} 遍。`)
    const [cmd, args] = rerunCommand(f)
    let good = 0
    for (let i = 0; i < RERUNS && good === i; i++) {
      const file = path.join(temp, `重跑-${n}-${i}.json`), extra = withReport(f.种类, args, file)
      const again = runner(cmd, extra.args, extra.env)
      if (passedAlone(f, again, readReport(f.种类, file, root))) good++
    }
    // 真毛病直接修，不算「不稳」；时过时不过的不管放不放行都记名单
    const why = good === RERUNS ? judge(f, scope, ledger, commit) : [`单独重跑第 ${good + 1} 遍没过，或没真跑到它，当真毛病查`]
    notes.push({ 种类: f.种类, 文件: f.文件, 标题: f.标题, 报错: f.各条报错.join('\n').slice(0, 600), 重跑过几遍: good, 放行: !why.length, 原因: why })
    if (why.length) pass = false
    console.log(why.length ? `不放行：${why.join('；')}。` : '3 遍都过，先放行，记进不稳名单，7 天内查清。')
  }
  return pass
}

// 先替换掉同路径的旧绿灯。即使中断，未结束的组也不能变成「通过」。
export function execute(plan, { commit, base, record, lanes = 1, ledger, runId }, runner = run) {
  const start = Date.now()
  const result = {
    ...(runId ? { 运行号: runId } : {}), 提交: commit, 基准: base, ...plan.info, 通过组: [], 失败组: [], 漏跑组: [...plan.info.应跑组],
    退出码: 1, 耗时秒: 0, 窗口路数: lanes, 时过时不过: [], 最慢: []
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-report-'))
  function save() {
    if (!record) return
    result.耗时秒 = (Date.now() - start) / 1000
    const next = record + '.' + process.pid + '.tmp'
    fs.mkdirSync(path.dirname(record), { recursive: true })
    try {
      fs.writeFileSync(next, JSON.stringify(result, null, 2) + '\n')
      fs.renameSync(next, record)
    } finally {
      fs.rmSync(next, { force: true })
    }
  }
  try {
    save()
    for (const [i, step] of plan.steps.entries()) {
      const kind = ledger ? kindOf(step) : undefined
      let code
      if (kind) {
        const got = runStep(step, kind, { file: path.join(temp, i + '.json'), lanes: step.single ? 1 : lanes, expect: step.files ?? plan.expect[kind], root }, runner)
        code = got.code
        const ran = got.items.filter(x => x.结果 !== '跳过')
        result.实际执行用例数 = (result.实际执行用例数 ?? 0) + ran.length
        result.最慢 = [...result.最慢, ...ran.map(({ 文件, 标题, 秒 }) => ({ 文件, 标题, 秒 }))].sort((a, b) => b.秒 - a.秒).slice(0, 15)
        if (got.broken) {
          result.报告问题 = got.broken
          console.log('\n测试报告不能算数：' + got.broken + '。')
        }
        if (code !== 0 && recheck(got, { scope: plan.scope, ledger, commit, temp }, runner, result.时过时不过)) code = 0
      } else code = runner(step.cmd, step.args)
      result.漏跑组.splice(0, step.labels.length)
      // 同一次 Playwright 失败时整批不能作为通过证据。
      if (code !== 0) {
        result.失败组.push(...step.labels)
        result.退出码 = code
        save()
        return code
      }
      result.通过组.push(...step.labels)
      save()
    }
    result.退出码 = 0
    save()
    return 0
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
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
  const { positionals, values: { base, diff: range, record: given, explain, clear, why } } = parseArgs({
    args, allowPositionals: true,
    options: { base: { type: 'string' }, diff: { type: 'string' }, record: { type: 'string' }, explain: { type: 'boolean' },
      clear: { type: 'string' }, why: { type: 'string' } }
  })
  if (mode === 'flaky') return flakyCommand(ledgerPath(root), { clear, why })
  const gate = mode === 'merge' || mode === 'release'
  // 排队跑 --完整 用 TEST_RECORD 指好了任务文件夹里的位置
  const record = gate && !explain ? process.env.TEST_RECORD : undefined
  if (!['related', 'core', 'pack', 'app', 'merge', 'release'].includes(mode)) throw new Error('请选择 related / core / pack / app / merge / release / flaky')
  if (given && !gate) throw new Error('只有 merge 或 release 才能记录结果')
  if (positionals.length && (mode !== 'related' || range)) throw new Error('只有 related 可直接传文件，不能和 --diff 混用')
  if (base && (mode !== 'merge' || range)) throw new Error('--base 只用于 merge，不能和 --diff 混用')
  if (range && !['merge', 'related'].includes(mode)) throw new Error('--diff 只用于 merge 或 related')
  // 合并前和定版的完整测试只从 排队跑 --完整 进：审过没有、跟没跟上主线、占不占名额都归它管
  const runId = process.env.TEST_RUN_ID
  if (gate && !explain && !runId) throw new Error('完整测试要走 ~/Documents/shipwright-调度/排队跑.py --完整 <任务文件夹> npm run test:' + mode + '（只看计划加 --explain）')
  const mainline = process.env.TEST_BASE
  if (gate && !explain && (base || range || given)) throw new Error('主线和结果位置由 排队跑 --完整 给，不用自己写 --base / --diff / --record')
  if (mode === 'merge' && !explain && !mainline) throw new Error('不知道跟哪条主线比（少了 TEST_BASE）')
  let commit = resolveCommit('HEAD')
  let baseline = commit
  let changes = []
  let windows
  if (mode === 'merge' || range) {
    const parts = range ? range.split('...') : [base ?? (explain ? undefined : mainline) ?? 'main', 'HEAD']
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
  const lanes = lanesFrom(process.env.TEST_LANES)
  if (gate && plan.info.窗口文件列表.length) console.log('窗口测试分', lanes, '路')
  return execute(plan, { commit, base: baseline, record, lanes, ...(gate ? { ledger: ledgerPath(root), runId } : {}) })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
