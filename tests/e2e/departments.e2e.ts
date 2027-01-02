import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { openClone } from '../../src/main/clones/store'
import { acceptGuard } from '../../src/main/employees/guard'
import { readEmployee } from '../../src/main/employees/store'
import { BEFORE_FALLBACK, config, FAKE_CLAUDE, launch, seedEmployee, tmp, type Launched } from './helpers'

// #147 侧栏加部门和搜索。改-/规-/留- 是需求对齐页里的行号；17 个编的员工。

const PEOPLE: [string, string, string][] = [
  ['研发员工', '用 Shipwright 帮你开发', '研发'], ['托管研发', '你给目标，它自己做到装进本机', '研发'], ['GitHub 自动贡献员', '统一管 GitHub 通知', '研发'],
  ['AI视频讲解员', '把复杂的 AI 知识点做成 B站视频', '视频内容'], ['视频剪辑师', '老板给素材，它剪成片', '视频内容'], ['视频测试bot', '临时用来试视频相关的东西', '视频内容'],
  ['推广设计师', '给 Crewdeck 做海报', '设计'], ['海报设计师', '做活动海报和展板', '设计'], ['PPT技能进化员', '用 RSI 的办法，让做 PPT 的技能越来越好', '设计'],
  ['机票价格研究员', '跟踪机票价格、提醒低价', '钱'], ['CodePal 价格维护员', '每周查各家模型官方价', '钱'], ['思考搭档', '陪你讨论观点', '生活'],
  ['读书参谋', '挑书、记读书笔记', '生活'], ['阳台植物记录员', '记录浇水和施肥', '生活'], ['电脑巡检员', '发现 Mac 卡顿', '电脑'], ['硬盘空间巡检员', '盯住 Mac 剩余空间', '电脑'], ['目标官', '按月给 AI 员工定目标', '电脑']
]
const shots = process.env.CREWDECK_DEPT_SHOTS
let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})
const shot = async (page: Page, name: string) => {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  await page.waitForTimeout(260)
  await page.screenshot({ path: path.join(shots, `${name}.png`) })
}

function office() {
  const place = { root: tmp('dept'), state: tmp('state') }
  const bin = path.join(place.state, 'claude')
  // 起草那一次单独回；平时聊天照旧走假 Claude
  fs.writeFileSync(bin, `#!/bin/sh\ncase "$*" in *--no-session-persistence*) cat >> '${place.state}/发出去.txt'; sh '${place.state}/怎么回.sh';; *) exec '${FAKE_CLAUDE}' "$@";; esac\n`, { mode: 0o755 })
  const people = [...PEOPLE]
  for (const [id, 头衔] of people) {
    seedEmployee(place.root, id, config({ 名字: id, 头衔, 主脑: 'claude' }), `我是${id}。`)
    acceptGuard(place, id)
  }
  const reply = (rows: unknown, before = '') => fs.writeFileSync(path.join(place.state, '怎么回.sh'), `${before}\ncat <<'EOF'\n${JSON.stringify({ result: JSON.stringify(rows) })}\nEOF\n`)
  return { ...place, people, reply, env: { CREWDECK_CHIEF: '1', CREWDECK_TASKS: '1', CREWDECK_BRAIN_CLAUDE: bin } }
}
type Office = ReturnType<typeof office>
/** 照部门分好的存档，直接开始用。 */
async function splitUp(page: Page, o: Office) {
  await page.evaluate(async (people) => {
    const now = await window.crewdeck.departments()
    const names = [...new Set(people.map(p => p[2]))]
    await window.crewdeck.departmentsAct({ 做: '分好', 部门: names.map(名字 => ({ 名字, 名单: now.在册.filter(p => people.some(x => x[0] === p.员工 && x[2] === 名字)) })) })
  }, o.people)
  await page.reload()
  await expect(page.locator('.rail')).toBeVisible()
}
const deptFile = (o: Office) => {
  const dir = path.join(o.state, '部门')
  const text = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.json'))!), 'utf8')
  return Object.fromEntries((JSON.parse(text) as { 部门: { 名字: string; 名单: { 员工: string }[] }[] }).部门.map(d => [d.名字, d.名单.map(p => p.员工).sort()]))
}
const center = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
async function drag(page: Page, from: Locator, to: { x: number; y: number }, release = true) {
  const a = await center(from)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(a.x - 8, a.y + 3, { steps: 2 })
  await page.mouse.move(to.x, to.y, { steps: 8 })
  if (release) await page.mouse.up()
}
const tab = (page: Page, name: string) => page.locator('.rail').getByRole('button', { name, exact: true })
const names = (page: Page) => page.locator('.list .employee-family > .row').evaluateAll(rows => rows.map(r => (r as HTMLElement).dataset.emp!))
const toast = (page: Page) => page.locator('.dept-toast')

test('改-01 第一次分：总管先分，走开再回来，改名、挪人、撤销，重开还在', async () => {
  const o = office()
  const order = (o.people.map(p => p[0]))
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await expect(page.locator('.list .row')).toHaveCount(17)
  await expect(page.locator('.rail')).toHaveCount(0) // 规-03 没分过还是一列
  await shot(page, '01-没分过')
  const before = fs.readFileSync(path.join(o.root, '员工', '研发员工', '员工.json'), 'utf8')
  const all = await page.evaluate(async () => (await window.crewdeck.departments()).在册.map(p => p.员工))
  const no = (id: string) => all.indexOf(id) + 1
  const groups = [...new Set(o.people.map(p => p[2]))].map(d => ({ 部门: d, 人: o.people.filter(p => p[2] === d && p[0] !== '目标官').map(p => no(p[0])) }))
  o.reply(groups, `while [ ! -f '${o.state}/放行' ]; do sleep 0.05; done`)
  await page.getByRole('button', { name: '分部门' }).click()
  await expect(page.getByRole('heading', { name: '总管在给 17 个人分部门' })).toBeVisible()
  await shot(page, '02-总管在分')
  // 1a 等的时候去跟别人聊
  await page.locator('.row[data-emp="读书参谋"]').click()
  await expect(page.locator('.dept-cover')).toHaveCount(0)
  await expect(page.locator('.pill-name')).toHaveText('读书参谋')
  fs.writeFileSync(path.join(o.state, '放行'), '')
  await expect(toast(page)).toContainText('总管分好部门了')
  await shot(page, '03-分好了弹一句')
  await toast(page).getByRole('button', { name: '接着弄' }).click()
  await expect(page.getByRole('heading', { name: '总管分成了 6 个部门，你看看' })).toBeVisible()
  await expect(page.locator('[data-left] .dept-who')).toHaveText(['目标官']) // 2a 漏的单列
  await shot(page, '04-你看过改过')
  const row = (name: string) => page.locator('.dept-plan section[data-row]').filter({ has: page.locator(`input[value="${name}"]`) })
  await drag(page, page.locator('.dept-who[data-who="目标官"]'), await center(row('钱')), false)
  await expect(row('钱')).toHaveClass(/tgt/)
  await page.keyboard.press('Escape') // 拖到一半取消，页面不退
  await page.mouse.up()
  await expect(page.locator('[data-left] .dept-who')).toHaveText(['目标官'])
  await drag(page, page.locator('.dept-who[data-who="目标官"]'), await center(row('钱')))
  await expect(page.locator('[data-left]')).toHaveCount(0)
  await page.locator('.dept-who[data-who="思考搭档"]').click()
  await page.getByRole('menuitem', { name: '设计' }).click()
  await row('生活').locator('input').fill('研发')
  await page.getByRole('button', { name: '就这样分' }).click()
  await expect(page.locator('.dept-row-err')).toHaveText('已经有「研发」了，换一个名字') // 2b
  await expect(page.locator('.dept-plan input[aria-invalid="true"]')).toBeFocused()
  await shot(page, '05-名字重了')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('过日子')
  await page.getByRole('button', { name: '就这样分' }).click()
  await expect(page.locator('.rail')).toBeVisible()
  await expect(toast(page)).toContainText('分成了 6 个部门')
  await shot(page, '06-就这样分')
  expect(deptFile(o)['钱']).toEqual(['CodePal 价格维护员', '目标官', '机票价格研究员'].sort())
  expect(deptFile(o)['设计']).toContain('思考搭档')
  const sent = fs.readFileSync(path.join(o.state, '发出去.txt'), 'utf8')
  expect(sent).toContain('挑书、记读书笔记')
  expect(sent).not.toContain('我是研发员工')
  await toast(page).getByRole('button', { name: '撤销' }).click()
  await expect(page.locator('.rail')).toHaveCount(0)
  // 再分一次，关掉重开还在，先停在全部（规-06）；员工文件夹一个字没动（留-06）
  await page.getByRole('button', { name: '分部门' }).click()
  await page.getByRole('button', { name: '就这样分' }).click()
  await tab(page, '钱').click()
  await L.app.close()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  await expect(L.page.locator('.rail')).toBeVisible()
  await expect(tab(L.page, '全部')).toHaveAttribute('aria-pressed', 'true')
  await expect(L.page.locator('.employee-family')).toHaveCount(17)
  expect(await names(L.page)).toHaveLength(order.length)
  expect(fs.readFileSync(path.join(o.root, '员工', '研发员工', '员工.json'), 'utf8')).toBe(before)
  expect(fs.readdirSync(path.join(o.root, '员工', '研发员工')).join()).not.toContain('部门')
})

test('改-01 没分成能再试、自己建；总管换成 Codex 先问；总管不在直接自己建', async () => {
  const o = office()
  fs.writeFileSync(path.join(o.state, '怎么回.sh'), 'exit 3')
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await page.getByRole('button', { name: '分部门' }).click()
  await expect(page.getByRole('heading', { name: '没分成' })).toBeVisible()
  await expect(page.locator('.dept-sub')).toHaveText('总管这次没回话，你的人都没动。')
  await shot(page, '07-没分成')
  await page.getByRole('button', { name: '我自己建' }).click()
  await expect(page.getByRole('heading', { name: '新部门' })).toBeVisible()
  await page.getByRole('button', { name: '取消' }).click()
  await page.evaluate(() => window.crewdeck.switchBrain('总管', 'codex'))
  await page.getByRole('button', { name: '分部门' }).click()
  await expect(page.getByRole('button', { name: '发给 Codex，让它分' })).toBeVisible()
  await shot(page, '08-换成 Codex 先问')
  await page.getByRole('button', { name: '先不分' }).click()
  expect(fs.readFileSync(path.join(o.state, '发出去.txt'), 'utf8').split('把下面这些').length).toBe(2) // 只有第一次那一遍
  fs.renameSync(path.join(o.root, '员工', '总管'), path.join(o.root, '走了的总管'))
  await page.reload()
  await page.getByRole('button', { name: '分部门' }).click()
  await expect(page.locator('.dept-note')).toHaveText('总管不在，先自己分。')
  await expect(page.locator('.side').getByRole('button', { name: '+ 总管' })).toBeVisible()
  await shot(page, '09-总管不在自己建')
})

test('改-02 点部门只看这个部门；按 ⌘ 数字去看别部门的人，部门不动；快捷键照整份名单', async () => {
  const o = office()
  openClone(o, readEmployee('视频剪辑师', path.join(o.root, '员工', '视频剪辑师')))
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const order = await names(page)
  await tab(page, '视频内容').click()
  await expect.poll(async () => (await names(page)).sort()).toEqual(['AI视频讲解员', '视频剪辑师', '视频测试bot'].sort())
  await expect(page.locator('.dept-head')).toContainText('视频内容3 人')
  await expect(page.locator('.clone-row')).toHaveCount(1) // 分身跟着本人
  await page.locator('.row[data-emp="视频剪辑师"]').click()
  await expect(tab(page, '视频内容')).toHaveAttribute('aria-pressed', 'true')
  await shot(page, '10-选了部门')
  await page.keyboard.press('Meta+3')
  await expect(page.locator('.pill-name')).toHaveText(order[1]!) // 第 1 个是总管（留-07）
  // 停在他不在的部门按，部门不跟着换
  const away = o.people.find(p => p[0] === order[1])![2] === '设计' ? '钱' : '设计'
  await tab(page, away).click()
  await page.keyboard.press('Meta+2')
  await page.keyboard.press('Meta+3')
  await expect(page.locator('.pill-name')).toHaveText(order[1]!)
  await expect(tab(page, away)).toHaveAttribute('aria-pressed', 'true')
  // 总管不算换人：不把部门换掉
  await tab(page, '钱').click()
  await page.locator('.rail-chief').click()
  await expect(page.locator('.pill-name')).toHaveText('总管')
  await expect(tab(page, '钱')).toHaveAttribute('aria-pressed', 'true')
})

test('停在一个部门里转一圈回话：点「等你的」里别部门的人，部门和名单都不动', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  await tab(page, '视频内容').click()
  await page.locator('.row[data-emp="视频剪辑师"]').click()
  const mine = await names(page)
  expect(mine).toHaveLength(3)
  const others = ['读书参谋', '机票价格研究员']
  await page.evaluate(async who => { for (const id of who) await window.crewdeck.send(id, '你好') }, others)
  const waits = page.locator('.wait-row')
  await expect(waits).toHaveCount(2, { timeout: 20_000 }) // 「等你的」照旧列所有部门的人
  await shot(page, '01-停在视频内容-两个别部门的人在等')
  for (const [i, who] of others.entries()) {
    await page.locator(`.wait-row[data-wait="${who}"]`).click()
    await expect(page.locator('.pill-name')).toHaveText(who)
    await expect(waits).toHaveCount(1 - i)
    await expect(tab(page, '视频内容')).toHaveAttribute('aria-pressed', 'true')
    expect(await names(page)).toEqual(mine)
    await expect(page.locator('.list .row.sel')).toHaveCount(0) // 他不在这个部门，名单里不亮谁
    await shot(page, `0${i + 2}-点了${who}`)
  }
  // 回完接着找自己部门的人，直接点得到
  await page.locator('.row[data-emp="AI视频讲解员"]').click()
  await expect(page.locator('.pill-name')).toHaveText('AI视频讲解员')
  await expect(page.locator('.row[data-emp="AI视频讲解员"]')).toHaveClass(/ sel/)
  await shot(page, '04-回到自己部门的人')
})

test('别部门的分身关掉：回到本人，部门不动，正填着的新部门那一页也不动', async () => {
  const o = office()
  const clone = openClone(o, readEmployee('思考搭档', path.join(o.root, '员工', '思考搭档')))
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  await tab(page, '视频内容').click()
  await page.evaluate(id => window.crewdeck.send(id, '你好'), clone.id)
  await page.locator(`.wait-row[data-wait="${clone.id}"]`).click({ timeout: 20_000 })
  await expect(page.locator('.pill-name')).toHaveText('思考搭档 · 2')
  await page.getByRole('button', { name: '＋部门' }).click()
  await page.keyboard.type('先写着')
  await page.evaluate(id => window.crewdeck.closeClone(id, 'now'), clone.id)
  await expect(page.locator('.pill-name')).toHaveText('思考搭档')
  await expect(page.locator('.dept-cover')).toBeVisible()
  await expect(page.locator('.dept-cover input').first()).toHaveValue('先写着')
  await page.keyboard.press('Escape')
  await expect(tab(page, '视频内容')).toHaveAttribute('aria-pressed', 'true')
})

test('改-05 拖过去换部门、右键换、部门里排先后、部门换先后；半路取消不算', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const who = page.locator('.row[data-emp="研发员工"]')
  const order = await names(page)
  await drag(page, who, await center(tab(page, '钱')), false)
  await expect(tab(page, '钱')).toHaveClass(/tgt/)
  await expect(page.locator('.dept-ghost')).toHaveText('研发员工')
  await shot(page, '11-拖到部门上')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await drag(page, who, { x: 700, y: 300 })
  expect(deptFile(o)['研发']).toContain('研发员工')
  expect(await names(page)).toEqual(order)
  await drag(page, who, await center(tab(page, '钱')))
  await expect(toast(page)).toContainText('研发员工 放到「钱」了')
  expect(deptFile(o)['钱']).toContain('研发员工')
  expect(await names(page)).toEqual(order) // 换部门不改先后
  await toast(page).getByRole('button', { name: '撤销' }).click()
  await expect.poll(() => deptFile(o)['研发']).toContain('研发员工')
  await who.click({ button: 'right' })
  await expect(page.getByRole('menu')).toContainText('研发现在在这')
  await shot(page, '12-右键换部门')
  await page.getByRole('menuitem', { name: '设计' }).click()
  await expect.poll(() => deptFile(o)['设计']).toContain('研发员工')
  // 规-05 部门里排先后，别部门的人位置不动
  await tab(page, '生活').click()
  const life = await names(page)
  const first = (await page.locator(`.row[data-emp="${life[0]}"]`).boundingBox())!
  await drag(page, page.locator(`.row[data-emp="${life[2]}"]`), { x: first.x + 80, y: first.y + 3 })
  await expect.poll(() => names(page)).toEqual([life[2], life[0], life[1]])
  await tab(page, '全部').click()
  const after = await names(page)
  expect(after.filter(n => !life.includes(n))).toEqual(order.filter(n => !life.includes(n)))
  expect(order.map((n, i) => life.includes(n) ? i : -1).filter(i => i >= 0)).toEqual(after.map((n, i) => life.includes(n) ? i : -1).filter(i => i >= 0))
  // 部门换先后
  const tabs = () => page.locator('.rail-mid button').evaluateAll(b => b.map(x => x.getAttribute('title')))
  const was = await tabs()
  const top = (await tab(page, was[0]!).boundingBox())!
  await drag(page, tab(page, was[2]!), { x: top.x + 20, y: top.y + 4 })
  await expect.poll(tabs).toEqual([was[2], was[0], was[1], ...was.slice(3)])
  await tab(page, was[2]!).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '往下挪' }).click()
  await expect.poll(tabs).toEqual([was[0], was[2], was[1], ...was.slice(3)])
})

test('改-04 加部门、改部门、删部门：像的人排前面不替你选，没弄完找得回，能撤销', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  await page.getByRole('button', { name: '＋部门' }).click()
  await expect(page.getByLabel('部门名字')).toBeFocused()
  await page.keyboard.type('巡检')
  const like = page.getByRole('region', { name: '名字或介绍像「巡检」' })
  await expect(like.locator('.dept-person')).toHaveCount(2)
  await expect(page.locator('.dept-person[aria-pressed="true"]')).toHaveCount(0)
  await like.locator('.dept-person').first().click()
  await expect(like.locator('.dept-person').first()).toContainText('从「电脑」挪过来')
  await shot(page, '13-新部门')
  // 3b 没弄完去点别人
  await page.locator('.row[data-emp="读书参谋"]').click()
  await expect(toast(page)).toContainText('新部门还没建完')
  await expect(page.locator('.rail-add .left-dot')).toBeVisible()
  await shot(page, '14-没弄完走开')
  await page.getByRole('button', { name: '＋部门' }).click()
  await expect(page.getByLabel('部门名字')).toHaveValue('巡检')
  await like.locator('.dept-person').nth(1).click()
  await page.getByRole('button', { name: '建好，放进 2 人' }).click()
  await expect(page.locator('.dept-head')).toContainText('巡检2 人')
  await shot(page, '15-建好')
  expect(deptFile(o)['巡检']).toEqual(['电脑巡检员', '硬盘空间巡检员'].sort())
  await page.getByRole('button', { name: '改部门' }).click()
  await page.getByLabel('搜人').fill('机票')
  await page.locator('.dept-person').click()
  await page.getByLabel('搜人').press('Escape') // 先清搜的字
  await expect(page.locator('.dept-cover')).toBeVisible()
  await page.getByLabel('部门名字').fill('设计')
  await page.getByLabel('部门名字').press('Enter')
  await expect(page.locator('.dept-err').first()).toHaveText('已经有「设计」了，换一个名字')
  await page.getByLabel('部门名字').fill('盯着')
  await shot(page, '16-改部门')
  await page.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => deptFile(o)['盯着']?.length).toBe(3)
  await page.getByRole('button', { name: '改部门' }).click()
  await page.getByRole('button', { name: '删掉部门' }).click()
  await expect(toast(page)).toContainText('删掉了「盯着」，3 个人在「没分部门」')
  await expect(page.locator('.rail').getByRole('button', { name: '没分部门' })).toBeVisible()
  await shot(page, '17-删掉部门')
  await toast(page).getByRole('button', { name: '撤销' }).click()
  await expect.poll(() => deptFile(o)['盯着']?.length).toBe(3)
})

test('右键直接删部门：菜单里写明人都留着，点一下就删，左边不跳走，能撤销；空部门不写那句', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const tabs = () => page.locator('.rail-mid button').evaluateAll(b => b.map(x => x.getAttribute('title')))
  const was = await tabs()
  await tab(page, '视频内容').click()
  await tab(page, '设计').click({ button: 'right' })
  const items = page.getByRole('menuitem')
  await expect(items).toHaveText(['改部门', '往上挪', '往下挪', '删掉部门人都留着'])
  await expect(items.first()).toBeFocused() // 回车不会误删
  await shot(page, '40-右键菜单')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  expect(await tabs()).toEqual(was)
  await tab(page, '设计').click({ button: 'right' })
  await items.last().click()
  await expect(toast(page)).toContainText('删掉了「设计」，3 个人在「没分部门」')
  await expect(page.locator('.dept-cover')).toHaveCount(0)
  await expect(page.locator('.dept-head')).toContainText('视频内容3 人')
  expect(await tabs()).toEqual([...was.filter(t => t !== '设计'), '没分部门'])
  expect(deptFile(o)['设计']).toBeUndefined()
  await shot(page, '41-删掉别的部门')
  await toast(page).getByRole('button', { name: '撤销' }).click()
  await expect.poll(tabs).toEqual(was)
  expect(deptFile(o)['设计']).toHaveLength(3)
  // 正看着的就是它：回「全部」，人都还在
  await tab(page, '视频内容').click({ button: 'right' })
  await items.last().click()
  await expect(tab(page, '全部')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.list .employee-family')).toHaveCount(17)
  await shot(page, '42-删掉正看着的')
  // 空部门
  await page.getByRole('button', { name: '＋部门' }).click()
  await page.getByLabel('部门名字').fill('空的')
  await page.getByRole('button', { name: '建好' }).click()
  await tab(page, '空的').click({ button: 'right' })
  await expect(items.last()).toHaveText('删掉部门')
  await shot(page, '43-空部门')
  await items.last().click()
  await expect(toast(page)).toContainText('删掉了「空的」')
  await expect(tab(page, '空的')).toHaveCount(0)
})

test('改-03 搜索：点框或 ⌘K，部门、人、分身、在做的事；都没有带去总管，不自动发；一次 Esc 退一层', async () => {
  const o = office()
  openClone(o, readEmployee('视频剪辑师', path.join(o.root, '员工', '视频剪辑师')))
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  const box = page.getByRole('dialog', { name: '找员工' })
  await expect(box.locator('[data-hit]')).toHaveCount(19) // 总管、17 人、1 个分身
  await expect(box.locator('[data-hit]').first()).toContainText('总管')
  await shot(page, '18-没打字')
  await page.keyboard.type('视频')
  await expect(box.locator('[data-dept]')).toHaveText('视频内容3 人')
  await expect(box.locator('mark').first()).toHaveText('视频')
  await shot(page, '19-搜视频')
  await page.keyboard.press('Enter')
  await expect(box).toHaveCount(0)
  await expect(tab(page, '视频内容')).toHaveAttribute('aria-pressed', 'true')
  // 分身搜得到，收着的也展开
  await page.locator('.employee-family').filter({ hasText: '视频剪辑师' }).getByRole('button', { name: '收起分身' }).click()
  await page.keyboard.press('Meta+k')
  await page.keyboard.type('· 2')
  await page.keyboard.press('Enter')
  await expect(page.locator('.clone-row.sel')).toBeVisible()
  await page.keyboard.press('Meta+k')
  await page.keyboard.type('目标')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  // 搜到别部门的人：打开他的对话，部门不动
  await expect(page.locator('.pill-name')).toHaveText('目标官')
  await expect(tab(page, '视频内容')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.row[data-emp="目标官"]')).toHaveCount(0)
  // 回到「全部」再搜：名单里看得见他
  await tab(page, '全部').click()
  await page.keyboard.press('Meta+k')
  await page.keyboard.type('目标')
  await page.keyboard.press('Enter')
  await expect(page.locator('.row[data-emp="目标官"]')).toBeInViewport()
  // 2a 2c 找不到：接在没发的话后面
  await page.locator('.rail-chief').click()
  await page.getByLabel('输入框').fill('我先写了半句')
  await page.keyboard.press('Meta+k')
  await page.keyboard.type('修水管')
  await expect(box.locator('.find-none')).toHaveText('没有员工或部门对得上「修水管」。')
  await shot(page, '20-找不到')
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('输入框')).toHaveValue('我先写了半句\n帮我找一个会「修水管」的人，没有合适的就招一个')
  expect(L.fake.read().filter(x => JSON.stringify(x).includes('修水管'))).toEqual([])
  // 规-12 一层一层退
  await page.getByRole('button', { name: '＋部门' }).click()
  await page.keyboard.type('甲')
  await page.locator('.row[data-emp="目标官"]').click({ button: 'right' })
  await page.keyboard.press('Meta+k')
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  await expect(page.locator('.dept-cover')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.dept-cover')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(tab(page, '全部')).toHaveAttribute('aria-pressed', 'true')
  // 2b 总管不在：叫回来
  fs.renameSync(path.join(o.root, '员工', '总管'), path.join(o.root, '走了的总管'))
  await page.reload()
  await expect(page.locator('.rail').getByRole('button', { name: '+ 总管' })).toBeVisible()
  await page.keyboard.press('Meta+k')
  await page.keyboard.type('修水管')
  await box.locator('[data-ask]').click()
  await expect(page.locator('.rail-chief')).toBeVisible()
})

test('改-06 右边那一页盖着对话：没发的字还在，底下点不到；新回复照样亮红，回去才清；⌘. 不停人', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page, fake } = L
  await splitUp(page, o)
  await page.locator('.row[data-emp="读书参谋"]').click()
  await page.getByLabel('输入框').fill('没发的半句')
  await page.getByRole('button', { name: '＋部门' }).click()
  await page.keyboard.type('先写着')
  expect(await page.locator('.stage').evaluate(e => (e as HTMLElement).inert)).toBe(true)
  // 右边最上面那一条平时能拖窗口：盖上以后点的是这一页，不是底下
  expect(await page.evaluate(() => !!document.elementFromPoint(700, 40)?.closest('.dept-cover'))).toBe(true)
  await page.evaluate(() => window.crewdeck.send('读书参谋', '你好')) // 正看着的就是他，只是被这一页盖着
  await expect(page.locator('.wait-row[data-wait="读书参谋"] .badge')).toBeVisible({ timeout: 20_000 })
  await page.locator('.wait-row[data-wait="读书参谋"]').click()
  await expect(page.getByLabel('输入框')).toHaveValue('没发的半句')
  await expect(page.locator('.wait-row')).toHaveCount(0)
  await page.getByLabel('输入框').fill('进度慢')
  await page.locator('.send').click()
  await expect(page.locator('.row[data-emp="读书参谋"] .busy-meta')).toBeVisible()
  await page.getByRole('button', { name: '＋部门' }).click()
  await page.keyboard.press('Meta+.')
  await page.waitForTimeout(400)
  await expect(page.locator('.row[data-emp="读书参谋"] .busy-meta')).toBeVisible()
  expect(JSON.stringify(fake.read())).not.toContain('interrupt')
  // ⌘I 先让开这一页，再看得到资料
  await page.keyboard.press('Meta+i')
  await expect(page.locator('.dept-cover')).toHaveCount(0)
  await expect(page.getByRole('complementary', { name: '员工资料' })).toBeVisible()
  await page.keyboard.press('Meta+.')
  await expect(page.locator('.row[data-emp="读书参谋"] .busy-meta')).toHaveCount(0, BEFORE_FALLBACK)
})

test('改-07 最小窗口 904：有部门那条时右边不比以前窄；断点跟着挪', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page, app } = L
  const width = async (w: number, h = 560) => {
    await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0]!.setSize(s[0]!, s[1]!), [w, h])
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(Math.max(w, 904))
  }
  await width(860)
  await expect(page.locator('.side')).toHaveCSS('width', '268px')
  await splitUp(page, o)
  await expect(page.locator('.side')).toHaveCSS('width', '312px')
  expect((await page.locator('.main').boundingBox())!.width).toBeGreaterThanOrEqual(860 - 268 - 8)
  await page.getByRole('button', { name: '＋部门' }).click()
  await page.keyboard.type('巡检')
  await shot(page, '21-最小窗口')
  await page.getByRole('button', { name: '取消' }).click()
  await page.locator('.row[data-emp="研发员工"]').click()
  await page.locator('.pill').click()
  const floats = () => page.locator('.panel').evaluate(e => getComputedStyle(e).position)
  for (const [w, want] of [[1045, 'static'], [1044, 'absolute'], [1001, 'absolute']] as const) {
    await width(w)
    expect(await floats(), String(w)).toBe(want)
  }
})

test('留-05 留-09 总管进了左边那条：有新回复照样挂红数字，出错的字挂在头像底下，点开就清', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const chief = page.locator('.rail-chief')
  await page.locator('.row[data-emp="思考搭档"]').click()
  await page.evaluate(() => window.crewdeck.send('总管', '你好'))
  await expect(chief.locator('.badge')).toHaveText('1', { timeout: 20_000 })
  await shot(page, '29-总管有新回复')
  await chief.click()
  await expect(chief.locator('.badge')).toHaveCount(0)
  await page.locator('.row[data-emp="思考搭档"]').click()
  await page.evaluate(() => window.crewdeck.send('总管', '登录失效'))
  await expect(chief.locator('.row-err')).toBeVisible({ timeout: 20_000 })
  await shot(page, '30-总管出错')
})

test('部门上下拖：拿起来跟着鼠标，经过的让出空位，松手落进去不跳；按 Esc、拖到别处松手都回原位', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const tabs = () => page.locator('.rail-mid button').evaluateAll(b => b.map(x => x.getAttribute('title')!))
  const mid = async (name: string) => (await center(tab(page, name))).y
  const was = await tabs()
  const [one, two, three, four] = was as [string, string, string, string]
  const home = Object.fromEntries(await Promise.all(was.map(async n => [n, await mid(n)] as const)))
  const gap = home[two]! - home[one]!
  await expect(tab(page, three)).toHaveCSS('cursor', 'grab')
  const x = (await center(tab(page, three))).x
  const start = home[three]! + 6 // 按在字的下半截，不是正中间

  // 拿起来、往上拖过两格：中心一直跟鼠标差同样多，经过的往下让一格，没经过的不动
  const lift = async () => {
    await page.mouse.move(x, start)
    await page.mouse.down()
    await page.mouse.move(x, start - 6, { steps: 3 })
  }
  await lift()
  await expect(tab(page, three)).toHaveCSS('cursor', 'grabbing')
  for (const y of [start - 20, start - 47, start - 80, start - 2 * gap]) {
    await page.mouse.move(x, y, { steps: 4 })
    expect(Math.abs(await mid(three) - (home[three]! + y - start)), `鼠标在 ${y} 时没跟住`).toBeLessThanOrEqual(1.5)
  }
  await expect.poll(async () => Math.round(await mid(one) - home[one]!)).toBe(gap)
  await expect.poll(async () => Math.round(await mid(two) - home[two]!)).toBe(gap)
  expect(Math.round(await mid(four) - home[four]!)).toBe(0)
  await shot(page, '30-拖到一半')

  // Esc：都回去，顺序没变，也没切部门
  const picked = await page.locator('.rail button[aria-pressed="true"]').getAttribute('title')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  for (const n of was) await expect.poll(async () => Math.round(await mid(n) - home[n]!)).toBe(0)
  expect(await tabs()).toEqual(was)
  // 拖到右边名单上松手：一样回去
  await lift()
  await page.mouse.move(x, start - 60, { steps: 4 })
  await page.mouse.move(x + 260, start - 60, { steps: 6 })
  await expect.poll(async () => Math.round(await mid(two) - home[two]!)).toBe(0) // 让开的先合上
  await page.mouse.up()
  for (const n of was) await expect.poll(async () => Math.round(await mid(n) - home[n]!)).toBe(0)
  expect(await tabs()).toEqual(was)
  expect(await page.locator('.rail button[aria-pressed="true"]').getAttribute('title')).toBe(picked)

  // 松手：每一帧记位置，谁也不许往回跳、不许一帧蹦一大截
  await lift()
  await page.mouse.move(x, start - 2 * gap + 14, { steps: 10 })
  await page.waitForTimeout(260)
  await page.evaluate(() => {
    const log: Record<string, number>[] = []
    Object.assign(window, { railLog: log })
    const tick = () => {
      log.push(Object.fromEntries([...document.querySelectorAll<HTMLElement>('.rail-mid button')].map(b => { const r = b.getBoundingClientRect(); return [b.title, r.top + r.height / 2] })))
      if (log.length < 60) requestAnimationFrame(tick)
    }
    tick()
  })
  await page.mouse.up()
  await expect.poll(tabs).toEqual([three, one, two, ...was.slice(3)])
  await expect.poll(() => page.evaluate(() => (window as unknown as { railLog: unknown[] }).railLog.length)).toBe(60)
  const log = await page.evaluate(() => (window as unknown as { railLog: Record<string, number>[] }).railLog)
  const want = { [three]: home[one]!, [one]: home[two]!, [two]: home[three]! }
  for (const n of was) {
    const path = log.map(f => f[n]!)
    const end = want[n] ?? home[n]!
    expect(Math.abs(path.at(-1)! - end), `${n} 没落到位`).toBeLessThanOrEqual(1)
    for (let i = 1; i < path.length; i++) expect(Math.abs(path[i]! - end), `${n} 第 ${i} 帧往回跳了`).toBeLessThanOrEqual(Math.abs(path[i - 1]! - end) + 1)
  }
  await expect.poll(() => Object.keys(deptFile(o)).slice(0, 3)).toEqual([three, one, two])

  // 鼠标点、拖过以后按键盘（比如截图的快捷键），不冒出选中框；用 Tab 走到的照旧有
  await tab(page, one).click()
  await page.keyboard.press('Shift')
  await expect(tab(page, one)).toHaveAttribute('aria-pressed', 'true')
  await expect(tab(page, one)).toHaveCSS('outline-style', 'none')
  await tab(page, one).focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('.rail button:focus')).not.toHaveCSS('outline-style', 'none')
})

test('部门多得放不下：拖到最底下自己往下滚，松手落在最后', async () => {
  const o = office()
  o.people.splice(0, o.people.length, ...PEOPLE.map((p, i): [string, string, string] => [p[0], p[1], `部门${i + 1}`]))
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const list = page.locator('.rail-mid')
  const box = (await list.boundingBox())!
  const room = await list.evaluate(el => el.scrollHeight - el.clientHeight)
  expect(room).toBeGreaterThan(100)
  const a = await center(tab(page, '部门2'))
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(a.x, box.y + box.height - 6, { steps: 12 })
  await expect.poll(() => list.evaluate(el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))).toBeLessThanOrEqual(1)
  expect(await list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(room + 1) // 不会越拖越长
  const held = await center(tab(page, '部门2')) // 滚的时候还在鼠标底下
  expect(Math.abs(held.y - (box.y + box.height - 6))).toBeLessThanOrEqual(24)
  await shot(page, '31-拖到底自己滚')
  await page.mouse.up()
  await expect.poll(() => page.locator('.rail-mid button').evaluateAll(b => b.map(x => x.getAttribute('title')).at(-1))).toBe('部门2')
  // 电脑设了「减弱动态效果」：照样能拖，不做滑动
  const moving = () => page.evaluate(() => document.getAnimations().filter(a => (a.effect as KeyframeEffect).target?.closest('.rail-mid')).length)
  await expect.poll(moving).toBe(0) // 上一次的滑动先走完
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const last = page.locator('.rail-mid button').last()
  const c = await center(last)
  await page.mouse.move(c.x, c.y)
  await page.mouse.down()
  await page.mouse.move(c.x, c.y - 48, { steps: 4 })
  await page.mouse.up()
  expect(await moving()).toBe(0)
  await expect.poll(() => page.locator('.rail-mid button').evaluateAll(b => b.map(x => x.getAttribute('title')).at(-2))).toBe('部门2')
})

test('松手没传进窗口（切走、按截图键）：拖着的人和部门都马上放下，不挂在半空，也不算数', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const cdp = await page.context().newCDPSession(page)
  const tabs = () => page.locator('.rail-mid button').evaluateAll(b => b.map(x => x.getAttribute('title')))
  const was = await tabs(), order = await names(page)
  const ways = {
    松手丢了: (x: number, y: number) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 }),
    切走了: () => page.evaluate(() => { window.dispatchEvent(new Event('blur')) })
  }
  for (const [way, lose] of Object.entries(ways)) {
    await drag(page, page.locator('.row[data-emp="研发员工"]'), await center(tab(page, '钱')), false)
    await expect(page.locator('.dept-ghost')).toBeVisible()
    const at = await center(tab(page, '钱'))
    await lose(at.x + 3, at.y + 3)
    await expect(page.locator('.dept-ghost'), way).toHaveCount(0, { timeout: 1000 })
    await expect(page.locator('.drop-line, .row.dragging, .rail .tgt'), way).toHaveCount(0)
    await page.mouse.up()
    await drag(page, tab(page, was[2]!), await center(tab(page, was[0]!)), false)
    await expect(page.locator('.rail .drg')).toHaveCount(1)
    const top = await center(tab(page, was[0]!))
    await lose(top.x + 3, top.y + 3)
    await expect(page.locator('.rail .drg'), way).toHaveCount(0, { timeout: 1000 })
    await page.mouse.up()
  }
  expect(await tabs()).toEqual(was)
  expect(await names(page)).toEqual(order)
  expect(deptFile(o)['研发']).toContain('研发员工')
  await drag(page, page.locator('.row[data-emp="研发员工"]'), await center(tab(page, '钱'))) // 之后照样能拖
  await expect.poll(() => deptFile(o)['钱']).toContain('研发员工')
})

test('没分部门：每个人右边有「放到」，点一下选部门；拖人时能放的部门亮起来，只有一个人时不画线', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await page.evaluate(async (people) => {
    const now = await window.crewdeck.departments()
    const names = [...new Set(people.map(p => p[2]))]
    await window.crewdeck.departmentsAct({ 做: '分好', 部门: names.map(名字 => ({ 名字, 名单: now.在册.filter(p => !['思考搭档', '目标官'].includes(p.员工) && people.some(x => x[0] === p.员工 && x[2] === 名字)) })) })
  }, o.people)
  await page.reload()
  await expect(page.locator('.row[data-emp="研发员工"]').getByRole('button', { name: /放到/ })).toHaveCount(0) // 只在「没分部门」里有
  await tab(page, '没分部门').click()
  const row = page.locator('.row[data-emp="思考搭档"]')
  const put = row.getByRole('button', { name: '把思考搭档放到部门里' })
  await shot(page, '32-没分部门')
  const sel = await page.locator('.pill-name').textContent()
  await put.click()
  await expect(page.getByRole('menu')).toBeVisible()
  await shot(page, '33-点放到')
  expect(await page.locator('.pill-name').textContent()).toBe(sel) // 点「放到」不算点开这个人
  await page.getByRole('menuitem', { name: '生活' }).click()
  await expect(toast(page)).toContainText('思考搭档 放到「生活」了')
  await expect.poll(() => deptFile(o)['生活']).toContain('思考搭档')
  // 只剩一个人：拖着没有先后可排，不画线；能放的部门亮，不能放的暗下去
  const one = page.locator('.row[data-emp="目标官"]')
  const here = await center(one)
  await drag(page, one, { x: here.x + 20, y: here.y + 120 }, false)
  await expect(page.locator('.dept-ghost')).toHaveText('目标官')
  await expect(page.locator('.drop-line')).toHaveCount(0)
  await expect(page.locator('.rail .can')).toHaveCount(6)
  await expect(tab(page, '没分部门')).not.toHaveClass(/can/)
  await shot(page, '34-拖着人')
  const a = await center(tab(page, '钱')), b = await center(tab(page, '生活'))
  await page.mouse.move(a.x, (a.y + b.y) / 2 - 1, { steps: 6 }) // 两格中间的缝也算，不闪
  await expect(tab(page, '钱')).toHaveClass(/tgt/)
  await shot(page, '35-到部门上')
  await page.mouse.up()
  await expect.poll(() => deptFile(o)['钱']).toContain('目标官')
  await expect(page.locator('.rail .can')).toHaveCount(0)
  await expect(tab(page, '没分部门')).toHaveCount(0) // 分完了就没有这一格，回到「全部」
  await expect(tab(page, '全部')).toHaveAttribute('aria-pressed', 'true')
})

test('拖人进部门：推过头、从「放到」上起手都放得进；没放进去说一声，自己取消的不说', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await page.evaluate(async (people) => {
    const now = await window.crewdeck.departments()
    const names = [...new Set(people.map(p => p[2]))]
    await window.crewdeck.departmentsAct({ 做: '分好', 部门: names.map(名字 => ({ 名字, 名单: now.在册.filter(p => !['思考搭档', '读书参谋', '目标官'].includes(p.员工) && people.some(x => x[0] === p.员工 && x[2] === 名字)) })) })
  }, o.people)
  await page.reload()
  await tab(page, '没分部门').click()
  const row = (id: string) => page.locator(`.row[data-emp="${id}"]`)
  const missed = toast(page).filter({ hasText: '没放进去，拖到部门名字上，亮了再松手' })
  const money = await center(tab(page, '钱'))
  const sel = await page.locator('.pill-name').textContent()

  // 差一点没碰到、停在「全部」上、拖到一半切走：都没放进去，都说一声
  const order = await names(page)
  for (const to of [{ x: 64, y: (await center(row('思考搭档'))).y }, await center(tab(page, '全部'))]) {
    await drag(page, row('思考搭档'), to)
    await expect(missed).toBeVisible()
    await page.reload()
    await tab(page, '没分部门').click()
  }
  await drag(page, row('思考搭档'), money, false)
  await expect(tab(page, '钱')).toHaveClass(/tgt/)
  await shot(page, '36-对着部门')
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')) })
  await expect(page.locator('.dept-ghost')).toHaveCount(0)
  await page.mouse.up()
  await expect(missed).toBeVisible()
  await shot(page, '37-没放进去')
  expect(deptFile(o)['钱']).not.toContain('思考搭档')

  // 推过头到窗口外面：一样绿、一样放进去，刚才那句收掉
  await drag(page, row('思考搭档'), { x: -12, y: money.y }, false)
  await expect(tab(page, '钱')).toHaveClass(/tgt/)
  await shot(page, '38-推过头')
  await page.mouse.up()
  await expect.poll(() => deptFile(o)['钱']).toContain('思考搭档')
  await expect(toast(page)).toHaveCount(1, BEFORE_FALLBACK)
  await expect(toast(page)).toContainText('思考搭档 放到「钱」了')

  // 从「放到」上起手拖；拖完不弹菜单，单击照旧弹，键盘也照旧
  const put = row('读书参谋').getByRole('button', { name: /放到/ })
  await drag(page, put, { x: 4, y: money.y }, false)
  await expect(page.locator('.dept-ghost')).toHaveText('读书参谋')
  await page.mouse.up()
  await expect.poll(() => deptFile(o)['钱']).toContain('读书参谋')
  await expect(page.getByRole('menu')).toHaveCount(0)
  const last = row('目标官').getByRole('button', { name: /放到/ })
  const p = await center(last)
  await drag(page, last, { x: p.x, y: p.y + 60 }) // 拖了一下又放下，不弹菜单
  await expect(page.getByRole('menu')).toHaveCount(0)
  await last.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await last.click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await page.locator('.pill-name').textContent()).toBe(sel) // 都不算点开这个人

  // 自己取消的不说：按 Esc、往右拖出去、放回他本来的部门
  await page.reload()
  await tab(page, '钱').click()
  const quiet = async () => { await page.waitForTimeout(150); await expect(missed).toHaveCount(0, BEFORE_FALLBACK); expect(await names(page)).toHaveLength(4) }
  await drag(page, row('思考搭档'), await center(tab(page, '生活')), false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await quiet()
  await drag(page, row('思考搭档'), { x: 700, y: 300 })
  await quiet()
  await drag(page, row('思考搭档'), { x: -12, y: money.y })
  await quiet()
  expect(order).toHaveLength(3)
})

/** 松手那一刻照屏幕上的底色记：哪几格是看得见的实心绿，有没有正在褪、正在变的。 */
const watchUp = (page: Page) => page.evaluate(() => {
  const probe = document.querySelector('.rail')!.appendChild(document.createElement('i'))
  probe.style.background = 'var(--accent)'
  const solid = getComputedStyle(probe).backgroundColor
  probe.remove()
  window.addEventListener('pointerup', () => {
    const rail = document.querySelector('.rail-mid')!.getBoundingClientRect()
    const tabs = [...document.querySelectorAll<HTMLElement>('.rail-mid [data-tab]')].map(b => {
      const r = b.getBoundingClientRect(), bg = getComputedStyle(b).backgroundColor
      const alpha = Number(/\/ ([\d.e-]+)\)|rgba\(.*, ([\d.]+)\)/.exec(bg)?.slice(1).find(Boolean) ?? 1)
      return { name: b.title, seen: Math.min(r.bottom, rail.bottom) - Math.max(r.top, rail.top), green: bg === solid, half: bg !== solid && alpha > 0.2 && !b.classList.contains('on') }
    })
    if (document.querySelector('.row.dragging')) Object.assign(window, { up: { green: tabs.filter(t => t.green && t.seen > 0).map(t => t.name), cut: tabs.some(t => t.green && t.seen < 8), half: tabs.filter(t => t.half).map(t => t.name) } })
  }, true)
})
/** 同一口气里连发几下，中间不让页面喘气：滚一下就松手、一下甩过去就松手，都是真会有的先后。 */
const inOneGo = (page: Page, who: string, x: number, y: number, more: { move?: boolean; scroll?: number }) => page.evaluate(({ who, x, y, more }) => {
  const el = document.querySelector(`.row[data-emp="${who}"]`)!
  const send = (type: string, buttons: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', button: type === 'pointermove' ? -1 : 0, buttons, clientX: x, clientY: y }))
  if (more.move) send('pointermove', 1)
  if (more.scroll) document.querySelector('.rail-mid')!.scrollTop += more.scroll
  send('pointerup', 0)
}, { who, x, y, more })
const atUp = (page: Page) => page.evaluate(() => (window as unknown as { up: { green: string[]; cut: boolean; half: string[] } }).up)

test('部门多得要滚：松手前绿着哪个就进哪个，没有看得见的绿就不换', async () => {
  test.setTimeout(60_000)
  const o = office()
  o.people.splice(0, o.people.length, ...PEOPLE.map((p, i): [string, string, string] => [p[0], p[1], `组${i + 1}`]))
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  await watchUp(page)
  const rail = page.locator('.rail-mid')
  const box = (await rail.boundingBox())!
  const who = '机票价格研究员'
  const home = Object.entries(deptFile(o)).find(([, l]) => l.includes(who))![0]
  let put = 0
  for (const [x, end, from, wait, wheel] of [[-12, 'bottom', 5, 60, 0], [-12, 'bottom', 5, 75, 0], [30, 'bottom', 5, 90, 0], [-12, 'top', 200, 65, 0], [30, 'top', 200, 85, 0], [30, 'mid', 0, 0, 48], [30, 'mid', 90, 20, -48], [-12, 'bottom', 5, 40, 0]] as const) {
    await rail.evaluate((el, top) => { el.scrollTop = top }, from)
    const y = end === 'bottom' ? box.y + box.height - 1 : end === 'top' ? box.y + 1 : box.y + box.height / 2
    await drag(page, page.locator(`.row[data-emp="${who}"]`), { x: 100, y }, false)
    await page.mouse.move(x, y)
    if (wheel) {
      await page.waitForTimeout(160) // 先让这一格绿稳了
      const was = await rail.evaluate(el => el.scrollTop)
      await page.mouse.wheel(0, wheel)
      await expect.poll(() => rail.evaluate(el => el.scrollTop), { intervals: [5] }).not.toBe(was)
    }
    if (wait) await page.waitForTimeout(wait)
    await page.mouse.up()
    const { green, cut, half } = await atUp(page)
    expect({ cut, half, many: green.length > 1 }, `${x} ${end} ${wait}`).toEqual({ cut: false, half: [], many: false })
    const seen = green[0]
    await expect(toast(page)).toHaveCount(1, BEFORE_FALLBACK)
    const now = Object.entries(deptFile(o)).find(([, l]) => l.includes(who))![0]
    expect(now, `${x} ${end} ${wait}`).toBe(seen ?? home)
    if (seen) {
      put++
      await expect(toast(page)).toContainText(`放到「${seen}」了`)
      await toast(page).getByRole('button', { name: '撤销' }).click()
      await expect.poll(() => deptFile(o)[home]).toContain(who)
    } else await expect(toast(page)).toContainText('没放进去')
  }
  expect(put).toBeGreaterThan(3)
  // 刚滚过一格、屏幕还没重画就松手：认的是刚才绿着的那格
  await rail.evaluate(el => { el.scrollTop = 0 })
  const mid = box.y + box.height / 2
  await drag(page, page.locator(`.row[data-emp="${who}"]`), { x: 30, y: mid }, false)
  await page.waitForTimeout(100)
  const lit = await page.locator('.rail .tgt').getAttribute('title')
  await inOneGo(page, who, 30, mid, { scroll: 48 })
  await expect(toast(page)).toContainText(`放到「${lit}」了`)
  expect(deptFile(o)[lit!]).toContain(who)
  await page.mouse.up()
})

test('从一格划到旁边一格马上松手：屏幕上绿着哪个就进哪个', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  await watchUp(page)
  const row = page.locator('.row[data-emp="电脑巡检员"]')
  for (const [from, to] of [['设计', '钱'], ['钱', '设计'], ['', '生活']] as const) {
    const at = await center(tab(page, to))
    if (from) {
      await drag(page, row, await center(tab(page, from)), false)
      await page.waitForTimeout(160)
    } else { // 一下甩过去：头一次挪动就到了
      const r = await center(row)
      await page.mouse.move(r.x, r.y)
      await page.mouse.down()
    }
    if (from) await page.mouse.move(at.x, at.y)
    else await inOneGo(page, '电脑巡检员', at.x, at.y, { move: true })
    await page.mouse.up()
    expect(await atUp(page), `${from}→${to}`).toEqual({ green: [to], cut: false, half: [] })
    await expect(toast(page)).toContainText(`放到「${to}」了`)
    expect(deptFile(o)[to]).toContain('电脑巡检员')
    await toast(page).getByRole('button', { name: '撤销' }).click()
    await expect.poll(() => deptFile(o)['电脑']).toContain('电脑巡检员')
  }
})

test('拖到一半部门变了：当场放下，绿的撤掉，说清原因；再拖一次就进', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  const row = page.locator('.row[data-emp="电脑巡检员"]')
  const changed = toast(page).filter({ hasText: '部门刚才变过，没放进去，再拖一次' })
  await drag(page, row, await center(tab(page, '设计')))
  await expect(toast(page)).toContainText('放到「设计」了')
  // 只是重读一遍、什么都没变：不打断
  await drag(page, row, await center(tab(page, '钱')), false)
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
  await page.waitForTimeout(150)
  await expect(tab(page, '钱')).toHaveClass(/tgt/)
  // 他原来在的部门变了（撤销了上一次）
  await toast(page).getByRole('button', { name: '撤销' }).evaluate(b => (b as HTMLElement).click())
  await expect(page.locator('.dept-ghost, .rail .tgt')).toHaveCount(0)
  await expect(changed).toBeVisible()
  await page.mouse.up()
  await expect.poll(() => deptFile(o)['电脑']).toContain('电脑巡检员')
  await drag(page, row, await center(tab(page, '钱')))
  await expect.poll(() => deptFile(o)['钱']).toContain('电脑巡检员')
  await expect(toast(page)).toHaveCount(1, BEFORE_FALLBACK)
  // 对着的那个部门被删了：不落到顶上来的那格
  await drag(page, row, await center(tab(page, '设计')), false)
  await page.evaluate(async () => {
    const d = (await window.crewdeck.departments()).部门.find(x => x.名字 === '设计')!
    await window.crewdeck.departmentsAct({ 做: '删', id: d.id, 原名: d.名字, 名单: d.名单 })
    window.dispatchEvent(new Event('focus'))
  })
  await expect(tab(page, '设计')).toHaveCount(0)
  await expect(page.locator('.dept-ghost, .rail .tgt')).toHaveCount(0)
  await page.mouse.up()
  await expect(changed).toBeVisible()
  expect(deptFile(o)['钱']).toContain('电脑巡检员')
})

test('拖到一半部门变了：往唯一的部门拖、它没了也说一声；只在名单里排先后的不说', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  const undo = () => page.locator('.dept-toast').getByRole('button', { name: '撤销' }).evaluate(b => (b as HTMLElement).click())
  const row = page.locator('.row[data-emp="电脑巡检员"]')
  // 唯一的部门：建好、拖过去亮着的时候撤销
  await page.evaluate(() => window.crewdeck.departments())
  await page.getByRole('button', { name: '分部门' }).click()
  await page.getByRole('button', { name: '我自己建' }).click()
  await page.getByRole('textbox', { name: /名字/ }).fill('唯一')
  await page.getByRole('button', { name: '建好' }).click()
  await expect(tab(page, '唯一')).toBeVisible()
  await tab(page, '全部').click()
  await drag(page, row, await center(tab(page, '唯一')), false)
  await expect(tab(page, '唯一')).toHaveClass(/tgt/)
  await undo()
  await expect(page.locator('.rail, .dept-ghost')).toHaveCount(0)
  await expect(toast(page)).toHaveText(['部门刚才变过，没放进去'], BEFORE_FALLBACK)
  await page.mouse.up()
  await expect(page.locator('.list .row')).toHaveCount(17)

  // 只在名单里上下拖：他的部门这时变了，放下，但不说没放进去
  await splitUp(page, o)
  await drag(page, row, await center(tab(page, '钱')))
  await expect(toast(page)).toContainText('放到「钱」了')
  const a = await center(row), before = await names(page)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(a.x, a.y - 125, { steps: 6 })
  await expect(page.locator('.drop-line')).toBeVisible()
  await undo()
  await expect(page.locator('.dept-ghost, .drop-line')).toHaveCount(0)
  await page.mouse.up()
  await page.waitForTimeout(100)
  await expect(toast(page)).toHaveCount(0, BEFORE_FALLBACK)
  expect(await names(page)).toEqual(before)
  expect(deptFile(o)['电脑']).toContain('电脑巡检员')
})

test('没放进去说不说，看鼠标进没进部门那条：从头像边上起手也说，名单里上下拖被打断不说', async () => {
  const o = office()
  L = await launch({ root: o.root, state: o.state, env: o.env })
  const { page } = L
  await splitUp(page, o)
  await tab(page, '生活').click()
  const row = page.locator('.row[data-emp="读书参谋"]')
  const b = (await row.boundingBox())!, money = await center(tab(page, '钱')), all = await center(tab(page, '全部'))
  const missed = toast(page).filter({ hasText: '没放进去，拖到部门名字上，亮了再松手' })
  const go = async (from: number, x: number, y: number, how: '松手' | '切走') => {
    await page.mouse.move(from, b.y + 20)
    await page.mouse.down()
    await page.mouse.move((from + x) / 2, (b.y + 20 + y) / 2, { steps: 3 })
    await page.mouse.move(x, y, { steps: 3 })
    await expect(page.locator('.dept-ghost')).toBeVisible()
    await expect(missed).toHaveCount(0, BEFORE_FALLBACK) // 又拖起来了，上次那句不留着
    if (how === '切走') await page.evaluate(() => { window.dispatchEvent(new Event('blur')) })
    await page.mouse.up()
  }
  for (const from of [b.x + 12, b.x + 120, b.x + b.width - 20]) {
    for (const how of ['松手', '切走'] as const) {
      await go(from, 59, all.y, how)
      await expect(missed, `${from} ${how}`).toHaveCount(1)
    }
    await go(from, 59, money.y, '切走')
    await expect(missed, `${from} 绿着切走`).toHaveCount(1)
    await go(from, Math.max(from - 35, b.x + 12), b.y + 8, '切走') // 名单里上下拖，偏了一点
    await page.waitForTimeout(80)
    await expect(missed, `${from} 上下拖`).toHaveCount(0, BEFORE_FALLBACK)
  }
  expect(deptFile(o)['生活']).toContain('读书参谋')
})
