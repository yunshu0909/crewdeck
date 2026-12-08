import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { REPO, launch, tmp, type Launched } from './helpers'

// #57 的毛病本身：总管起草的员工检查没过，对话里却先出了一张点不了的卡。
// 这个用例不需要任何测试钩子：只看旧代码会不会把没过的草稿卡先摆出来。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

test('R 草稿检查没过时，总管对话里不出「入职」卡（#57）', async () => {
  const root = tmp('root')
  const state = tmp('state')
  const dir = path.join(root, '总管的桌面', '草稿', '笔记员')
  fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8')) as Record<string, unknown>
  fs.writeFileSync(
    path.join(dir, '员工.json'),
    JSON.stringify({ ...cfg, 名字: '笔记员', 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: path.join(root, '还没建的文件夹') }, null, 2)
  )
  fs.writeFileSync(path.join(dir, '我是谁.md'), '我是笔记员，每周帮老板整理笔记。')
  L = await launch({ root, state, env: { CREWDECK_CHIEF: '1' } })
  const { page } = L
  await page.locator('.chief').click()
  await page.waitForTimeout(6000) // 等过一轮 5 秒的草稿轮询：旧代码这时已经把卡摆出来了
  await expect(page.locator('.draft-card')).toHaveCount(0)
  // 只认草稿卡里的按钮：侧栏总管那一行的话里也会出现「入职」两个字，不能拿它当卡
  await expect(page.locator('.draft-card').getByRole('button', { name: '入职' })).toHaveCount(0)
})
