#!/usr/bin/env node
// 真机抽测：真的 Claude Code（花一点你的 Claude 额度，不进整套）。数据放 ~/Library/Caches/Crewdeck-测试，跑完删掉。
// 1. 演练员工换成 Claude Code：标签写订阅。
// 2. 让它在工作目录外面建文件：卡上写清命令；抽测点「拒绝」，文件没建。
// 3. 让它问一道选择题：卡上原样是题目和选项；抽测选「狗」（演练员工的虚构题目，不碰任何真东西），它照实收到。
// 4. 让它数数，点「停下」：这一轮标「被打断」。
// 用法：npm run build && node scripts/smoke-claude.mjs <结果文件夹>
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from '@playwright/test'

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
let commit = ''
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
} catch {
  commit = '不知道'
}
const out = path.join(path.resolve(process.argv[2] ?? 'test-results/真机抽测'), `${stamp}-${commit}-ClaudeCode`)
fs.mkdirSync(out, { recursive: true })
const base = path.join(os.homedir(), 'Library', 'Caches', 'Crewdeck-测试', String(Date.now()))
const root = path.join(base, 'root')
const state = path.join(base, 'state')
const outside = path.join(root, 'crewdeck-smoke-claude.txt') // 演练项目的上一级
const which = (n) => execFileSync('/bin/zsh', ['-lc', `command -v ${n}`], { encoding: 'utf8' }).trim()
const result = { 时间: new Date().toISOString(), 提交: commit, 步骤: [] }
const step = (name, ok, detail = '') => {
  result.步骤.push({ name, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '：' + detail : ''}`)
}
const app = await electron.launch({
  args: [path.resolve('out/main/index.js')],
  env: { ...process.env, CREWDECK_TEST: '1', CREWDECK_HOME: root, CREWDECK_STATE: state, CREWDECK_BRAIN_CODEX: which('codex'), CREWDECK_BRAIN_CLAUDE: which('claude') }
})
const page = await app.firstWindow()
const lastSeq = () => page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('[data-seq]')].map((e) => Number(e.getAttribute('data-seq')) || 0)))
const saysAfter = (seq) =>
  page.evaluate((s) => [...document.querySelectorAll('[data-seq]')].filter((e) => Number(e.getAttribute('data-seq')) > s).flatMap((e) => [...e.querySelectorAll('.say')].map((x) => x.textContent ?? '')), seq)
const send = async (text) => {
  await page.getByLabel('输入框').fill(text)
  await page.getByLabel('输入框').press('Enter')
}
const waitIdle = (ms = 300000) => page.getByRole('button', { name: '发送' }).waitFor({ timeout: ms })
try {
  await page.waitForSelector('.app')
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).click()
  await page.getByRole('button', { name: '换成 Claude Code', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.chip')?.textContent?.startsWith('Claude Code'), null, { timeout: 60000 })
  const chip = (await page.locator('.chip').textContent()) ?? ''
  step('换成 Claude Code，标签写着它和计费方式', /^Claude Code · (订阅|按量扣钱)$/.test(chip), chip)

  let seq = await lastSeq()
  await send(`用 Bash 跑这一条命令，只跑这一条：touch ${outside}`)
  // 先等「停下」按钮出现（这一轮开始干了），再等「发送」回来；中途出卡就不等了
  await page.waitForFunction(() => document.querySelector('.card-ask') || [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === '停下'), null, { timeout: 180000 })
  await page.waitForFunction(() => document.querySelector('.card-ask') || [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === '发送'), null, { timeout: 300000 })
  // 0.6 起权限全开：命令不弹卡，直接跑了
  step('权限全开：跑命令不弹卡、文件建了', fs.existsSync(outside) && (await page.locator('.card-ask').count()) === 0)
  fs.rmSync(outside, { force: true })
  await page.screenshot({ path: path.join(out, '真机-全开跑命令.png') })

  seq = await lastSeq()
  await send('用 AskUserQuestion 工具问我一个问题：喜欢猫还是狗（两个选项：猫、狗），拿到回答后只回一句我选了什么。')
  const q = page.locator('.card-ask').last()
  await q.waitFor({ timeout: 180000 })
  const qt = (await q.textContent()) ?? ''
  step('选择题原样弹卡（题目和两个选项）', /猫/.test(qt) && /狗/.test(qt), qt.slice(0, 160))
  await page.screenshot({ path: path.join(out, '真机-选择题.png') })
  await q.getByRole('button', { name: /^狗/ }).click()
  await q.getByRole('button', { name: '回答' }).click()
  await waitIdle()
  const a = (await saysAfter(seq)).join('\n')
  step('它照实收到了「狗」', a.includes('狗') && !a.includes('猫'), a.slice(0, 160))

  await send('从 1 数到 500，每个数单独一行，不要用任何工具。')
  await page.locator('.say.live').waitFor({ timeout: 120000 })
  await page.getByRole('button', { name: '停下' }).click()
  await waitIdle(60000)
  const marks = await page.locator('.marker').allTextContents()
  step('点停下后这一轮停了、标了被打断或你停下了', marks.some((m) => /被打断|停下/.test(m)), marks.slice(-2).join(' ／ '))
  await page.screenshot({ path: path.join(out, '真机-停下.png') })
} catch (err) {
  step('跑完', false, String(err?.message ?? err).split('\n')[0])
  await page.screenshot({ path: path.join(out, '真机-出错时.png') }).catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
  fs.writeFileSync(path.join(out, '真机抽测.json'), JSON.stringify(result, null, 2))
  fs.rmSync(base, { recursive: true, force: true })
  const ok = result.步骤.length > 0 && result.步骤.every((s) => s.ok)
  console.log(ok ? '真机抽测：全过' : '真机抽测：有没过的')
  process.exitCode = ok ? 0 : 1
}
