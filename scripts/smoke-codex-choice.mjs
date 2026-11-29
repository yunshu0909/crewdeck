#!/usr/bin/env node
// 真机抽测：真的 Codex（花一点你的 Codex 额度，不进整套）。数据放 ~/Library/Caches/Crewdeck-测试，跑完删掉。
// 让 Codex 用 request_user_input_async 问「猫 / 狗」：窗口里要在原话下面出一排按钮；点「狗」，
// 答案要回到同一个会话，它下一句说收到狗。
// 用法：npm run build && node scripts/smoke-codex-choice.mjs <结果文件夹>
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from '@playwright/test'

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
let commit = '不知道'
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
} catch {
  // 不在仓库里就写不知道
}
const out = path.join(path.resolve(process.argv[2] ?? 'test-results/真机抽测'), `${stamp}-${commit}-Codex异步选择`)
fs.mkdirSync(out, { recursive: true })
const base = path.join(os.homedir(), 'Library', 'Caches', 'Crewdeck-测试', String(Date.now()))
const root = path.join(base, 'root')
const state = path.join(base, 'state')
const codex = execFileSync('/bin/zsh', ['-lc', 'command -v codex'], { encoding: 'utf8' }).trim()
const result = { 时间: new Date().toISOString(), 提交: commit, codex, 步骤: [] }
const step = (name, ok, detail = '') => {
  result.步骤.push({ name, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '：' + detail : ''}`)
}

const app = await electron.launch({
  args: [path.resolve('out/main/index.js')],
  env: { ...process.env, CREWDECK_TEST: '1', CREWDECK_HOME: root, CREWDECK_STATE: state, CREWDECK_BRAIN_CODEX: codex }
})
const page = await app.firstWindow()
try {
  await page.waitForSelector('.app')
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).waitFor()
  // 输入框下面写着现在用的大脑；0.8.4 起这里只写名字，计费放在大脑面板里
  await page.getByLabel('输入框').waitFor()
  step('当前大脑', true, (await page.locator('.brainline, .chip').allTextContents().catch(() => [])).join(' ') || 'Codex')

  await page.getByLabel('输入框').fill('请用 request_user_input_async 工具问我一个问题：船帆选猫还是狗？选项只要「猫」「狗」两个。必须用这个工具，不要用文字列选项。等我回答以后，只回一句「你选了X」。')
  await page.getByLabel('输入框').press('Enter')
  const pick = page.locator('.msg-choice')
  await pick.waitFor({ timeout: 180000 })
  const text = (await pick.textContent()) ?? ''
  step('回话下面出选项按钮，题面和猫、狗都在', /猫/.test(text) && /狗/.test(text), text.slice(0, 160))
  await page.screenshot({ path: path.join(out, '真机-异步选择.png') })

  // 异步提问不用等它做完：这一轮还在跑也能点，答案插进这一轮
  await pick.getByRole('button', { name: '狗', exact: true }).click()
  await page.waitForFunction(() => [...document.querySelectorAll('.say')].some((x) => (x.textContent ?? '').includes('你选了')), null, { timeout: 180000 })
  const me = (await page.locator('.me').last().textContent()) ?? ''
  const said = [...(await page.locator('.say').allTextContents())].filter((x) => x.includes('你选了')).at(-1) ?? ''
  step('点「狗」后，答案记成你说的那句', /狗/.test(me), me)
  step('Codex 在同一个会话里收到「狗」', /狗/.test(said), said.slice(0, 160))
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(out, '真机-答完.png') })
} catch (err) {
  step('跑完', false, String(err?.message ?? err))
} finally {
  fs.writeFileSync(path.join(out, '真机抽测.json'), JSON.stringify(result, null, 2))
  await app.close().catch(() => undefined)
  const ok = result.步骤.length > 0 && result.步骤.every((s) => s.ok)
  if (ok) fs.rmSync(base, { recursive: true, force: true })
  else console.log(`没过的现场留在 ${base}`)
  console.log(ok ? '真机抽测：全过' : '真机抽测：有没过的')
  process.exitCode = ok ? 0 : 1
}
