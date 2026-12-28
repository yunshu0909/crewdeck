// 完整测试里没过的那几项怎么办：单独重跑 3 遍，按规矩判放不放行，并记进「不稳名单」。
// 规矩：有一遍不过 = 真毛病；3 遍都过，但属于显示或数据不对、退出和关后台程序、这件改到的功能、30 天内第二次，也不放行，当次查清。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { groups, groupsForTest } from '../tests/test-groups.mjs'

export const RERUNS = 3
/** 一下子没过这么多，不是「偶尔不稳」，不重跑。 */
export const TOO_MANY = 10
const DAY = 24 * 3600_000
const AGAIN_DAYS = 30
export const FIX_DAYS = 7

const clean = (s) => String(s ?? '').replace(/\u001b\[[0-9;]*m/g, '').trim()
const relative = (root, file) => path.relative(root, path.resolve(root, file)).split(path.sep).join('/')
const seconds = (ms) => Math.round((ms ?? 0) / 100) / 10
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return undefined } }

/**
 * 读一份测试报告，整理成同一个样子：items 是每一项（文件、层层分组加标题、过没过），broken 写明为什么不能信。
 * 主动跳过的不算漏；被打断、没轮到的算漏，整份就不能信。
 */
export function readReport(kind, file, root) {
  const json = readJson(file)
  if (!json) return { items: [], files: [], broken: '没有测试报告，或报告读不懂' }
  return kind === '单测' ? readVitest(json, readJson(file + '.end'), root) : readPlaywright(json, root)
}

export function readVitest(json, end, root) {
  if (!Array.isArray(json.testResults) || !json.testResults.length) return { items: [], files: [], broken: '报告里一项都没有' }
  const items = []
  let broken = !end ? '不知道单测是怎么结束的' : end.怎么结束 === 'interrupted' ? '单测被打断了' : end.外面的错 ? '有测试外面冒出来的错' : ''
  for (const suite of json.testResults) {
    const file = relative(root, suite.name)
    if (suite.status === 'failed' && !suite.assertionResults.some((t) => t.status === 'failed')) broken ||= file + ' 整份没跑起来'
    for (const t of suite.assertionResults) {
      const names = [...t.ancestorTitles, t.title]
      const 结果 = t.status === 'passed' ? '过' : t.status === 'failed' ? '没过' : '跳过'
      items.push({ 种类: '单测', 文件: file, 层: names, 标题: names.join(' > '), 结果, 秒: seconds(t.duration), 各条报错: (t.failureMessages ?? []).map(clean) })
    }
  }
  return { items, files: json.testResults.map((x) => relative(root, x.name)), broken }
}

export function readPlaywright(json, root) {
  if (!Array.isArray(json.suites) || !Array.isArray(json.errors)) return { items: [], files: [], broken: '报告不完整' }
  const items = []
  let broken = json.errors.length ? '有测试外面冒出来的错' : ''
  const dir = json.config?.rootDir ?? path.join(root, 'tests/e2e')
  const walk = (suite, names) => {
    for (const child of suite.suites ?? []) walk(child, [...names, child.title])
    for (const spec of suite.specs ?? []) {
      const file = relative(root, path.join(dir, spec.file)), all = [...names, spec.title]
      for (const test of spec.tests) {
        const last = test.results.at(-1)
        const meant = test.expectedStatus === 'skipped' || (test.annotations ?? []).some((a) => a.type === 'skip' || a.type === 'fixme')
        if (test.status === 'skipped' && !meant) broken ||= '有没轮到或跑到一半被打断的'
        items.push({
          种类: '窗口', 文件: file, 报告里的文件名: spec.file, 层: all, 标题: all.join(' > '), 结果: test.status === 'skipped' ? '跳过' : test.status === 'expected' ? '过' : '没过',
          秒: seconds(last?.duration), 各条报错: (last?.errors ?? []).map((e) => clean(e.message))
        })
      }
    }
  }
  for (const suite of json.suites) walk(suite, [])
  return { items, files: [...new Set(items.map((x) => x.文件))], broken }
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 单独重跑这一项的命令：按文件和完整标题认，同一行循环生成的几项也分得开。 */
export function rerunCommand(f) {
  return f.种类 === '单测'
    ? ['npx', ['vitest', 'run', f.文件, '-t', '^' + escape(f.层.join(' > ')) + '$', '--allowOnly=false']]
    : ['npx', ['playwright', 'test', '/' + escape(f.文件) + '$', '--grep', '(?:^| )' + escape([f.报告里的文件名, ...f.层].join(' ')) + '$', '--workers=1', '--forbid-only']]
}

/** 给命令加上报告：playwright 靠环境变量，vitest 靠参数。 */
export function withReport(kind, args, file) {
  return kind === '窗口'
    ? { args: [...args, '--reporter=list,json'], env: { PLAYWRIGHT_JSON_OUTPUT_FILE: file } }
    : { args: [...args, '--reporter=default', '--reporter=json', '--reporter=./scripts/vitest-end.mjs', '--outputFile.json=' + file], env: { VITEST_END_FILE: file + '.end' } }
}

/** 重跑一遍算不算过：要看到就是这一项、真跑了、过了。只看退出码会把「一项都没选中」当成过。 */
export function passedAlone(f, code, report) {
  const ran = report.items.filter((x) => x.结果 !== '跳过')
  return code === 0 && !report.broken && ran.length === 1 && ran[0].文件 === f.文件 && ran[0].标题 === f.标题 && ran[0].结果 === '过'
}

/**
 * 认得出只是「等的东西没来」：没等到元素、超时，而且没摆出一个不对的实际值。认不出的一律当成数据或显示不对。
 * 一项可能带好几条报错（收尾时又冒一条），每条都得是才算。Received 后面只认「没找到元素」；「+ …」是逐行比对里多出来的内容。
 */
const WAITED = /element\(s\) not found|Test timeout of|Timeout:? \d+ ?ms|timed out|等不到|等太久/i
const WRONG = /AssertionError|unexpected value|^\s*\+ |Received(?!: +<element\(s\) not found>$)/m
const onlyWaited = (text) => WAITED.test(text) && !WRONG.test(text)
const LEAVING = /退出|强退|关掉|关应用|关窗|收尾|收掉|收干净|残留|后台|进程|quit|exit|kill|cleanup|shutdown|lifecycle|clone-close/i

/** 3 遍都过之后，还有哪些理由不放行。空的就是可以放行。unknown：这件改到、但说不清属于哪组功能的文件。 */
export function holdReasons(f, { names = [], changed = [], unknown = [], ledger = [], now = Date.now() }) {
  const why = []
  if (LEAVING.test(f.文件 + ' ' + f.标题)) why.push('跟退出、关后台程序有关')
  if (!f.各条报错.length || !f.各条报错.every(onlyWaited)) why.push('显示或数据不对，不是单纯等太久')
  const own = f.种类 === '单测'
    ? names.some((n) => groups[n]?.unit.test(path.basename(f.文件, '.test.ts')))
    : groupsForTest(f.文件).some((g) => names.includes(g))
  if (own || changed.includes(f.文件)) why.push('是这件改到的功能')
  else if (unknown.length) why.push('这件改了 ' + unknown.slice(0, 3).join('、') + (unknown.length > 3 ? ' 等' : '') + '，说不清跟它有没有关系')
  if (ledger.some((x) => x.文件 === f.文件 && x.标题 === f.标题 && now - Date.parse(x.时间) < AGAIN_DAYS * DAY)) why.push(AGAIN_DAYS + ' 天内第二次出现')
  return why
}

/** 名单放在 git 公共目录：各个代码副本共用一份，不进仓库、不会推出去。 */
export function ledgerPath(root) {
  const dir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim()
  return path.join(path.resolve(root, dir), 'crewdeck-不稳名单.json')
}

const goodRow = (x) => x && typeof x === 'object' && typeof x.编号 === 'string' && typeof x.文件 === 'string' && typeof x.标题 === 'string' &&
  Number.isFinite(Date.parse(x.时间)) && (x.查清 === undefined || (typeof x.查清?.说明 === 'string' && x.查清.说明.trim()))

/** 坏了就报错停下，不当成空名单。 */
export function readLedger(file) {
  if (!fs.existsSync(file)) return []
  const rows = readJson(file)
  if (!Array.isArray(rows) || !rows.every(goodRow)) throw new Error('不稳名单读不懂，先看看它坏在哪：' + file)
  return rows
}

const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }

/** 拿着锁重读、改、写回：几个副本同时改，谁的都不丢。拿锁的程序没了就接过来。 */
export function editLedger(file, edit) {
  const lock = file + '.锁'
  for (let i = 0; ; i++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' })
      break
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      let owner = 0
      try { owner = Number(fs.readFileSync(lock, 'utf8')) } catch { /* 刚放开 */ }
      if (owner && !alive(owner)) fs.rmSync(lock, { force: true })
      else if (i > 100) throw new Error('不稳名单一直被占着：' + lock)
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
  try {
    const rows = readLedger(file)
    const out = edit(rows)
    const temp = file + '.' + process.pid + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(rows, null, 2) + '\n')
    fs.renameSync(temp, file)
    return out
  } finally {
    fs.rmSync(lock, { force: true })
  }
}

/** 判放不放行，时过时不过的顺手记进名单。用当场重读的名单判「第二次」，不拿几分钟前的。 */
export function judge(f, scope, file, commit, now = Date.now()) {
  return editLedger(file, (rows) => {
    const why = holdReasons(f, { ...scope, ledger: rows, now })
    rows.push({ 编号: randomBytes(3).toString('hex'), 时间: new Date(now).toISOString(), 提交: commit, 种类: f.种类, 文件: f.文件, 标题: f.标题, 报错: f.各条报错.join('\n').slice(0, 600), 放行: !why.length, 原因: why })
    return why
  })
}

/** npm run test:flaky：看名单；--clear 编号 --why "查出什么、怎么改的" 划掉一项；有没清的就退出码 1（推 GitHub 前跑）。 */
export function flakyCommand(file, { clear, why }, now = Date.now()) {
  if (clear) {
    if (!why?.trim()) throw new Error('要写 --why：查出什么、怎么改的')
    editLedger(file, (rows) => {
      const hit = rows.find((x) => x.编号 === clear && !x.查清)
      if (!hit) throw new Error('名单里没有还没查清的「' + clear + '」')
      hit.查清 = { 时间: new Date(now).toISOString(), 说明: why.trim() }
    })
  }
  const open = readLedger(file).filter((x) => !x.查清)
  if (!open.length) console.log('不稳名单是空的。')
  for (const x of open) {
    const days = Math.floor((now - Date.parse(x.时间)) / DAY)
    console.log(`${x.编号} · ${days >= FIX_DAYS ? '超期 ' : ''}${days} 天前 · ${x.文件} · ${x.标题}${x.放行 ? '' : ' · 当时没放行：' + x.原因.join('、')}`)
  }
  return open.length ? 1 : 0
}
