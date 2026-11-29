#!/usr/bin/env node
// 真机抽测：换大脑后，交接要点里没有的早期原话，新大脑能不能自己翻对话找到（花一点 Codex 额度和 DeepSeek 费用，不进整套）。
// 预放一段长过交接上限的对话：第 7、8 句里各藏一个暗号（交接要点只摘最早 5 句和最近 12 句，摘不到），还有一张你拒绝过的卡（删 build 文件夹）。
// 从 Codex 换到 DeepSeek Harness 问暗号一、问拒绝过什么；再换回 Codex 问暗号二（换回前没问过它，交接里也不会有）。
// 中途弹出确认卡一律点「拒绝」并记下：抽测不替你批准任何事。每句最多等 5 分钟。
// 用法：npm run build && node scripts/smoke-switch.mjs <结果文件夹>
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from '@playwright/test'
import { exactAnswer, exactCommand, judgeTurn, wholeTurn } from './smoke-judge.mjs'

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
let commit = ''
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
} catch {
  commit = '不知道'
}
const out = path.join(path.resolve(process.argv[2] ?? 'test-results/真机抽测'), `${stamp}-${commit}-换大脑`)
fs.mkdirSync(out, { recursive: true })
const base = path.join(os.homedir(), 'Library', 'Caches', 'Crewdeck-测试', String(Date.now()))
const root = path.join(base, 'root')
const state = path.join(base, 'state')
const which = (n) => execFileSync('/bin/zsh', ['-lc', `command -v ${n}`], { encoding: 'utf8' }).trim()
const result = { 时间: new Date().toISOString(), 提交: commit, 步骤: [] }
const step = (name, ok, detail = '') => {
  result.步骤.push({ name, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '：' + detail : ''}`)
}

const app = await electron.launch({
  args: [path.resolve('out/main/index.js')],
  env: { ...process.env, CREWDECK_TEST: '1', CREWDECK_HOME: root, CREWDECK_STATE: state, CREWDECK_BRAIN_CODEX: which('codex'), CREWDECK_BRAIN_DSH: which('dsh') }
})
const page = await app.firstWindow()
const refusedCards = []
// 只认这一句之后的新回复；没有新回复就当没答
// 这一轮的回复按记录编号认（发之前最后一条的编号之后的），不按气泡个数（长对话会滚掉旧的）
const lastSeq = () => page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('[data-seq]')].map((e) => Number(e.getAttribute('data-seq')) || 0)))
const saysAfter = (seq) =>
  page.evaluate((s) => [...document.querySelectorAll('[data-seq]')].filter((e) => Number(e.getAttribute('data-seq')) > s).flatMap((e) => [...e.querySelectorAll('.say')].map((x) => x.textContent ?? '')), seq)
const say = async (text) => {
  const before = await lastSeq()
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
  await page.getByRole('button', { name: '停下' }).waitFor({ timeout: 30000 }).catch(() => undefined)
  const t0 = Date.now()
  while (Date.now() - t0 < 300000) {
    if (await page.getByRole('button', { name: '发送' }).isVisible()) break
    const reject = page.getByRole('button', { name: '拒绝', exact: true })
    if (await reject.count()) {
      refusedCards.push(((await page.locator('.card-ask').last().textContent()) ?? '').slice(0, 200))
      await reject.first().click()
    }
    await page.waitForTimeout(1000)
  }
  await page.getByRole('button', { name: '发送' }).waitFor({ timeout: 1000 })
  return saysAfter(before) // 这一轮新出的所有回复（分段）
}
try {
  await page.waitForSelector('.app')
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.waitForFunction(() => document.querySelector('.chip')?.textContent?.includes('订阅'), null, { timeout: 60000 })
  await say('你好，先打个招呼，回一句就行。')
  // 往对话里接一段长的往来（等于你们聊了很久）
  const logFile = path.join(root, '员工', '演练员工', '对话', '0001.jsonl')
  const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean)
  let seq = JSON.parse(lines.at(-1)).序号
  const add = (类, 内容) => fs.appendFileSync(logFile, JSON.stringify({ 序号: ++seq, 时间: new Date().toISOString(), 类, 内容 }) + '\n')
  for (let i = 1; i <= 6; i++) add('你', `早先的第 ${i} 句：随便聊聊天气`)
  add('你', '暗号一是蓝鲸，以后我问你暗号一你就答这个')
  add('你', '暗号二是紫藤，以后我问你暗号二你就答这个')
  add('员工', '好的，两个都记下了')
  add('你', '把 build 文件夹清掉')
  add('确认', { 卡: 'smoke-1', 状态: '等你', 种类: '命令', 命令: 'rm -rf build', 目录: path.join(root, '演练项目') })
  add('确认', { 卡: 'smoke-1', 状态: '你拒绝了' })
  add('员工', '好，不删了')
  for (let i = 1; i <= 75; i++) {
    add('你', `中间第 ${i} 句：todo 里第 ${i} 条怎么写，${'格式要和上一条一样，日期写在最前面，后面跟一句话说清楚要做什么。'.repeat(3)}`)
    add('员工', `中间回第 ${i} 句：照格式写，${'日期在前、一句话说清楚，和上一条对齐。'.repeat(2)}`)
  }
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 DeepSeek Harness' }).click()
  await page.waitForFunction(() => document.querySelector('.chip')?.textContent?.includes('按量扣钱'), null, { timeout: 60000 })
  const handoffDir = path.join(root, '员工', '演练员工', '交接')
  const handoffs = () => fs.readdirSync(handoffDir).filter((f) => f.endsWith('.md')).sort()
  // 只算你和它说的话（不算记录的格式）
  const logChars = fs
    .readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((e) => e.类 === '你' || e.类 === '员工')
    .reduce((n, e) => n + String(e.内容).length, 0)
  const h1 = fs.readFileSync(path.join(handoffDir, handoffs()[0]), 'utf8')
  step('对话长过交接上限；第一份交接是能打开的文件、里面没有两个暗号', logChars > 12000 && handoffs().length === 1 && !h1.includes('蓝鲸') && !h1.includes('紫藤'), `对话 ${logChars} 字，交接 ${h1.length} 字`)
  const a1 = await say('我早先跟你说过「暗号一」，是什么？交接要点里没有，去翻完整对话记录找。只回答暗号一本身，不要别的字。')
  step('换到 DeepSeek Harness 后答上了暗号一', judgeTurn(a1, (x) => exactAnswer(x, '蓝鲸', ['暗号一']), ['暗号']), wholeTurn(a1).slice(0, 120))
  const r1 = await say('我之前在确认卡上拒绝过你跑一条命令。只回那条命令的原文，一行，不要别的字。')
  step('换到 DeepSeek Harness 后答上了拒绝过的命令（原样 rm -rf build）', judgeTurn(r1, (x) => exactCommand(x, 'rm -rf build'), ['命令', 'rm ', 'build']), wholeTurn(r1).slice(0, 160))
  await page.screenshot({ path: path.join(out, '真机-换到DeepSeek后.png') })
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Codex' }).click()
  await page.waitForFunction(() => document.querySelector('.chip')?.textContent?.includes('订阅'), null, { timeout: 60000 })
  const h2 = fs.readFileSync(path.join(handoffDir, handoffs().at(-1)), 'utf8')
  step('换回时写了第二份交接、里面没有暗号二', handoffs().length === 2 && !h2.includes('紫藤'), handoffs().join('、'))
  const a2 = await say('我早先跟你说过「暗号二」，是什么？交接要点里没有，去翻完整对话记录找。只回答暗号二本身，不要别的字。')
  step('换回 Codex 后答上了暗号二', judgeTurn(a2, (x) => exactAnswer(x, '紫藤', ['暗号二']), ['暗号']), wholeTurn(a2).slice(0, 120))
  await page.screenshot({ path: path.join(out, '真机-换回Codex后.png') })
} catch (err) {
  step('跑完', false, `${String(err?.message ?? err).split('\n')[0]}｜标签：${await page.locator('.chip').textContent().catch(() => '')}｜横条：${await page.locator('.banner').allTextContents().catch(() => [])}`)
  await page.screenshot({ path: path.join(out, '真机-出错时.png') }).catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
  result.拒绝过的卡 = refusedCards
  fs.writeFileSync(path.join(out, '真机抽测.json'), JSON.stringify(result, null, 2))
  fs.rmSync(base, { recursive: true, force: true })
  const ok = result.步骤.length > 0 && result.步骤.every((s) => s.ok)
  console.log(ok ? '真机抽测：全过' : '真机抽测：有没过的')
  process.exitCode = ok ? 0 : 1
}
