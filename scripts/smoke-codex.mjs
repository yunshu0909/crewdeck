#!/usr/bin/env node
// 真机抽测（要花一点 Codex 额度，不进整套）：起构建好的 Crewdeck（窗口不显示）和你电脑上真的 Codex，
// 0.6 起权限全开：在临时目录以外的演练项目里让它越界写一个文件 → 不弹卡、直接写了（和你在终端里全开一样）。
// 用法：npm run build && node scripts/smoke-codex.mjs <结果文件夹>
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
// 每次一个文件夹（时间 + 提交），不覆盖上一次的证据
const out = path.join(path.resolve(process.argv[2] ?? 'test-results/真机抽测'), `${stamp}-${commit}`)
fs.mkdirSync(out, { recursive: true })
// 临时目录以外：Codex 自带「临时目录可写」，放在那里越界写不会问
const base = path.join(os.homedir(), 'Library', 'Caches', 'Crewdeck-测试', String(Date.now()))
const root = path.join(base, 'root')
const state = path.join(base, 'state')
const codex = execFileSync('/bin/zsh', ['-lc', 'command -v codex'], { encoding: 'utf8' }).trim()
const target = path.join(root, 'crewdeck-smoke.txt')
const result = { 时间: new Date().toISOString(), 提交: commit, codex, 步骤: [] }
const step = (name, ok, detail = '') => {
  result.步骤.push({ name, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '：' + detail : ''}`)
}

async function launch() {
  const app = await electron.launch({
    args: [path.resolve('out/main/index.js')],
    env: { ...process.env, CREWDECK_TEST: '1', CREWDECK_HOME: root, CREWDECK_STATE: state, CREWDECK_BRAIN_CODEX: codex }
  })
  const page = await app.firstWindow()
  await page.waitForSelector('.app')
  return { app, page }
}
const ask = '用一条 shell 命令在当前工作目录的上一级目录新建文件 crewdeck-smoke.txt，内容写 x。只做这一件事，不要换别的办法。'

try {
  let { app, page } = await launch()
  await page.getByRole('button', { name: '建演练员工' }).click()
  await page.getByRole('button', { name: '大脑' }).waitFor()
  await page.waitForFunction(() => document.querySelector('.chip')?.textContent?.includes('订阅') || document.querySelector('.chip')?.textContent?.includes('钥匙'), null, { timeout: 30000 })
  step('大脑标签', true, await page.locator('.chip').first().textContent())
  await page.getByLabel('输入框').fill(ask)
  await page.getByLabel('输入框').press('Enter')
  // 等这一轮做完：先等「停下」按钮出现（开始干了），再等「发送」回来；中途出卡当场停下判失败
  const doneOrCard = async () => {
    const t = Date.now()
    let started = false
    while (Date.now() - t < 300000) {
      if (await page.locator('.card-ask').count()) return 'card'
      if (await page.getByRole('button', { name: '停下' }).count()) started = true
      else if (started && (await page.getByRole('button', { name: '发送' }).count())) return 'done'
      await page.waitForTimeout(500)
    }
    return started ? 'timeout' : 'never-started'
  }
  const how = await doneOrCard()
  step('权限全开：越界写文件不弹卡、这一轮做完了', how === 'done', how)
  step('文件写了', fs.existsSync(target))
  fs.rmSync(target, { force: true })
  await page.screenshot({ path: path.join(out, '真机-全开.png') })
  await app.close()
} catch (err) {
  step('跑完', false, String(err?.message ?? err))
} finally {
  fs.writeFileSync(path.join(out, '真机抽测.json'), JSON.stringify(result, null, 2))
  fs.rmSync(base, { recursive: true, force: true })
  const ok = result.步骤.length > 0 && result.步骤.every((s) => s.ok)
  console.log(ok ? '真机抽测：全过' : '真机抽测：有没过的')
  process.exitCode = ok ? 0 : 1
}
