import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { Departments } from '../../src/main/employees/departments'
import { acceptGuard } from '../../src/main/employees/guard'
import { ensureChief } from '../../src/main/service'
import { config, launch, logLines, REPO, seedEmployee, tmp, type Launched } from './helpers'

// #168 总管管员工：跟总管说一句就办。假大脑照测试放好的「演练.json」（或话里的「演练管员工 {…}」）把要办的写进自己文件夹，等回话再说。
// 截图存到 CREWDECK_SHOTS 指的文件夹（没设就不存）。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})
const SHOTS = process.env.CREWDECK_SHOTS
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) }

const PEOPLE: [string, string][] = [
  ['文案助手', '内容'], ['标题参谋', '内容'], ['线索侦探', '系统维护'], ['海报设计师', ''], ['页面测试bot', '测试专用'],
  ['旅行参谋', '闲聊读书'], ['一位名字特别特别长长长长长长长长长长长长长长长长长长长长长长长的员工', ''], ['读书搭子', '闲聊读书']
]
/** 老板这句话：假大脑照后面那段办，Crewdeck 照前面这句核对。 */
const words = (ask: Record<string, unknown>) => {
  const who = [ask.谁].flat().join('和'), dept = [ask.部门].flat().join('、')
  switch (ask.操作) {
    case '分部门': return (ask.改 as { 谁: string; 到: string }[]).map(m => m.到 ? `把${m.谁}放到${m.到}` : `把${m.谁}挪出来`).join('，')
    case '删除': return `把${who}删了`
    case '找回': return `把${who}找回来`
    case '改部门名': return `把${dept}改名叫${String(ask.改成)}`
    case '删部门': return `${dept}这个部门删了`
    case '建部门': return `建个部门叫${dept}`
    default: return `草稿放到${dept}`
  }
}
async function office(opts: { theme?: 'light' | 'dark'; env?: Record<string, string>; before?: (root: string, state: string) => void } = {}) {
  const root = tmp('root'), state = tmp('state')
  const place = { root, state }
  ensureChief(place, path.join(REPO, 'templates'))
  const file = path.join(root, '员工', '总管', '员工.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')) as object, 主脑: 'codex' }))
  acceptGuard(place, '总管')
  for (const [id] of PEOPLE) {
    seedEmployee(root, id, config({ 名字: id, 头衔: '演练', 能换成: [], 工作目录: `{根}/${id}的桌面` }), `我是${id}。`)
    acceptGuard(place, id)
  }
  opts.before?.(root, state)
  const D = new Departments(place, () => '总管')
  const here = D.people()
  expect(D.act({ 做: '放', 人: PEOPLE.filter(p => p[1]).map(([id, 到]) => ({ ...here.find(p => p.员工 === id)!, 到 })) }).没成).toBeUndefined()
  L = await launch({ root, state, ...(opts.theme ? { theme: opts.theme } : {}), env: { CREWDECK_CHIEF: '1', ...opts.env } })
  const { page } = L
  await page.locator('.chief, .rail-chief').first().click()
  const say = async (ask: Record<string, unknown>, more: { 慢收?: true } = {}) => {
    const json = JSON.stringify({ ...ask, ...more }), desk = path.join(root, '员工', '总管', '管员工')
    const alone = ask.操作 === '删除' // 整句话就是「把谁删了」才出卡：要办什么另放一份给假大脑，不夹在老板的话里
    if (alone) fs.mkdirSync(desk, { recursive: true })
    if (alone) fs.writeFileSync(path.join(desk, '演练.json'), json)
    await page.getByLabel('输入框').fill(alone ? words(ask) : `${words(ask)}。演练管员工 ${json}`)
    await page.getByLabel('输入框').press('Enter')
  }
  const depts = () => Object.fromEntries(D.read().部门.map(d => [d.名字, d.名单.map(p => p.员工)]))
  return { root, state, page, say, depts, app: L.app }
}
const card = (page: Page) => page.locator('.card-ask.rm').last()
const todo = (page: Page) => page.locator('.todo-row')
const row = (page: Page, id: string) => page.locator(`.list .row[data-emp="${id}"]`)

test('演-01 说一句就分好部门：左边马上变，撤销全回去；左边看哪个部门不替他换', async () => {
  const { page, say, depts } = await office()
  await page.locator('.rail').getByRole('button', { name: '内容', exact: true }).click()
  await page.locator('.rail-chief').click()
  await say({ 操作: '分部门', 改: [{ 谁: '文案助手', 到: '试验田' }, { 谁: '海报设计师', 到: '试验田' }, { 谁: '线索侦探', 到: '' }] })
  const c = page.locator('.card.dp')
  await expect(c).toContainText('3 位换了部门')
  await expect(c).toContainText('文案助手 → 试验田（新建）原来在「内容」')
  await expect(c).toContainText('线索侦探 → 没分部门原来在「系统维护」')
  expect(depts()).toMatchObject({ 试验田: ['文案助手', '海报设计师'], 系统维护: [] })
  await expect(page.locator('.rail').getByRole('button', { name: '试验田', exact: true })).toBeVisible()
  await expect(row(page, '文案助手')).toHaveCount(0) // 正看着「内容」，它已经不在这儿
  await expect(row(page, '标题参谋')).toBeVisible()
  await shot(page, '01-分部门')
  await c.getByRole('button', { name: '撤销' }).click()
  await expect(c).toContainText('已撤销')
  await expect(row(page, '文案助手')).toBeVisible()
  expect(depts()).toEqual({ 内容: ['文案助手', '标题参谋'], 系统维护: ['线索侦探'], 测试专用: ['页面测试bot'], 闲聊读书: ['旅行参谋', '读书搭子'] })

  // 很多位：先列 4 位，点开看全部；自己又拖过以后撤不了
  await say({ 操作: '分部门', 改: PEOPLE.map(([谁]) => ({ 谁, 到: '一锅端' })) })
  const many = page.locator('.card.dp').last()
  await expect(many).toContainText('还有 4 位，看全部')
  await many.getByRole('button', { name: '还有 4 位，看全部' }).click()
  await expect(many.locator('.s i')).toHaveCount(8)
  await page.evaluate(() => window.crewdeck.departmentsAct({ 做: '建', 名字: '我自己建的', 加: [] }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(many).toContainText('后来又改过，撤销不了')
  await expect(many.getByRole('button', { name: '撤销' })).toHaveCount(0)
  await say({ 操作: '改部门名', 部门: '一锅端', 改成: '大家' })
  await expect(page.locator('.card.dp').last()).toContainText('部门改了名，里面 8 位都还在')
  await shot(page, '02-部门改名')
})

test('演-02 删一位聊过天、有例行任务的再找回来：答得上以前聊的，部门和任务都在', async () => {
  const routine = '- 每天 9:00 看线索'
  const { root, state, page, say, depts } = await office({ before: r => fs.writeFileSync(path.join(r, '员工', '线索侦探', '例行任务.md'), routine + '\n') })
  await row(page, '线索侦探').click()
  await page.getByLabel('输入框').fill('你好')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到：你好')
  await page.locator('.rail-chief').click()
  await say({ 操作: '删除', 谁: ['线索侦探'] }, { 慢收: true })
  await expect(page.locator('.say').last()).toContainText('还没删')
  await expect(page.locator('.card-ask.rm')).toHaveCount(0) // 它这一轮还没说完
  await expect(card(page)).toContainText('删除「线索侦探」？')
  const c = card(page)
  await expect(c).toContainText('对话、记忆都挪到「删掉的员工」文件夹，一直留着，跟总管说一声就能找回来。例行任务会停。')
  await expect(c).toContainText(/上次找它：\d+ 月 \d+ 日/)
  await expect(c.locator('.x')).toHaveCount(0) // 只有一位，没有 ✕
  await expect(todo(page)).toHaveCount(1)
  await expect(todo(page)).toContainText('删除')
  await expect(todo(page)).toContainText('线索侦探')
  await shot(page, '03-删除卡')
  // 走开去聊别的，点左边那行回来，卡就在眼前
  await row(page, '文案助手').click()
  await todo(page).click()
  await expect(c).toBeInViewport()
  // 它的大脑没立刻退出：这一会儿按钮写「正在删除…」，点不动
  const pid = Object.values(JSON.parse(fs.readFileSync(path.join(state, '大脑进程.json'), 'utf8')) as Record<string, { 员工: string; pid: number }>).find(p => p.员工 === '线索侦探')!.pid
  process.kill(pid, 'SIGSTOP')
  await c.getByRole('button', { name: '删除', exact: true }).click()
  await expect(c.getByRole('button', { name: '正在删除…' })).toBeDisabled()
  await shot(page, '03-正在删')
  process.kill(pid, 'SIGCONT')
  await expect(c).toContainText('删了「线索侦探」')
  await expect(c).toContainText('资料留着')
  await expect(todo(page)).toHaveCount(0)
  await expect(row(page, '线索侦探')).toHaveCount(0)
  expect(fs.existsSync(path.join(root, '删掉的员工', '线索侦探', '对话'))).toBe(true)
  await shot(page, '04-删了')
  // 说了找回也只出卡：点了才回来
  const removed = page.locator('.card-ask.rm').first()
  await say({ 操作: '找回', 谁: ['线索侦探'] }, { 慢收: true })
  await expect(page.locator('.say').last()).toContainText('还没回来')
  await expect(page.locator('.card-ask.rm')).toHaveCount(1)
  await expect(c).toContainText('找回「线索侦探」？')
  await expect(c).toContainText(/\d+ 月 \d+ 日删的/)
  await expect(c).toContainText('以前的对话、记忆、部门都在。回来以后，例行任务到点就接着跑。')
  await expect(c.locator('.x')).toHaveCount(0)
  await expect(todo(page)).toHaveText(/找回.*线索侦探/)
  await shot(page, '05-找回卡')
  expect(fs.existsSync(path.join(root, '员工', '线索侦探'))).toBe(false)
  await row(page, '文案助手').click()
  await todo(page).click()
  await expect(c).toBeInViewport()
  await c.getByRole('button', { name: '找回来' }).click()
  await expect(row(page, '线索侦探')).toBeVisible()
  await expect(c).toContainText('回来了，在「系统维护」')
  await expect(removed).toContainText('回来了，在「系统维护」')
  await expect(todo(page)).toHaveCount(0)
  expect(depts()).toMatchObject({ 系统维护: ['线索侦探'] })
  await shot(page, '05-找回来')
  await c.getByRole('button', { name: '去找它' }).click()
  await expect(page.locator('.say').first()).toContainText('收到：你好')
  await expect(page.locator('.guard')).toHaveCount(0) // 不用再过目
  await page.getByLabel('输入框').fill('还记得吗')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.say').last()).toContainText('收到：还记得吗')
  expect(L!.fake.read().some(l => l.类 === '接会话')).toBe(true)
  expect((await page.evaluate(() => window.crewdeck.detail('线索侦探'))).例行任务).toMatchObject([{ 开着: true }])
})

test('演-03 正干活时去删：只说它就不出卡；几位里有一位忙，单列、不算人数；✕、算了、点下去才忙的', async () => {
  const { root, page, say, app } = await office()
  const busy = async (id: string) => {
    await row(page, id).click()
    await page.getByLabel('输入框').fill('慢慢来慢')
    await page.getByLabel('输入框').press('Enter')
    await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
    await page.locator('.rail-chief').click()
  }
  await busy('页面测试bot')
  await say({ 操作: '删除', 谁: ['页面测试bot'] })
  await expect(page.locator('.say').last()).toContainText('都在忙，现在不能删')
  await expect(page.locator('.card-ask.rm')).toHaveCount(0)
  await say({ 操作: '删除', 谁: ['页面测试bot', '海报设计师', '旅行参谋', PEOPLE[6]![0]] })
  const c = card(page)
  await expect(c).toContainText('删除这 3 位？')
  await expect(c.locator('.hold-on')).toContainText('这次不删：它正在干活，做完才能删')
  await expect(c.locator('.x')).toHaveCount(3)
  await expect(todo(page)).toContainText('3 位：海报设计师、旅行参谋')
  // 定稿尺寸：卡最宽 520，一行最矮 38，头像 28，名字 13.5，小字 12，说明 12.5，标题 14
  const size = await c.evaluate(el => {
    const css = (q: string) => getComputedStyle(el.querySelector(q)!)
    const box = (q: string) => el.querySelector(q)!.getBoundingClientRect()
    return { 卡: el.getBoundingClientRect().width, 行: box('.r').height, 头像: box('.av').width, 叉: box('.x').width, 名字: css('.name').fontSize, 小字: css('.sig').fontSize, 说明: css('.keep').fontSize, 标题: css('.h').fontSize, 距: box('.row-text').left - box('.av').right }
  })
  expect(size).toMatchObject({ 卡: 520, 头像: 28, 叉: 26, 名字: '13.5px', 小字: '12px', 说明: '12.5px', 标题: '14px', 距: 10 })
  expect(size.行).toBeGreaterThanOrEqual(38)
  await shot(page, '06-几位-有一位忙')
  // 窗口缩到最小：字不挤出卡外，按钮都还在
  const full = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; const old = w.getSize(); w.setSize(...w.getMinimumSize() as [number, number]); return old })
  await expect.poll(() => c.evaluate(el => el.getBoundingClientRect().right <= innerWidth && [...el.querySelectorAll('.r, .f, .keep')].every(x => x.scrollWidth <= x.clientWidth))).toBe(true)
  await shot(page, '06-最小窗')
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setSize(w!, h!), full)
  await c.getByRole('button', { name: '不删旅行参谋' }).click()
  await expect(c).toContainText('删除这 2 位？')
  await busy('海报设计师')
  await card(page).getByRole('button', { name: '删除这 2 位' }).click()
  await expect(c).toContainText('删了 1 位，2 位没删')
  await expect(c.locator('[data-who="海报设计师"]')).toContainText('没删：它正在干活，等它做完再点「再试」')
  expect(fs.existsSync(path.join(root, '员工', '海报设计师'))).toBe(true)
  await shot(page, '07-一位没删')
  await say({ 操作: '删除', 谁: ['读书搭子'] })
  await expect(card(page)).toContainText('删除「读书搭子」？')
  await card(page).getByRole('button', { name: '算了' }).click()
  await expect(page.locator('.card-done').last()).toHaveText('没删：读书搭子')
  await shot(page, '07-算了')
  await expect(todo(page)).toHaveCount(0)
  expect(fs.existsSync(path.join(root, '员工', '读书搭子'))).toBe(true)
})

test('卡上别的几样：换成新卡、出卡后改了名、找回时有同名的、原来的部门没了；看着的部门一直不替他换', async () => {
  const { root, page, say, depts } = await office()
  await page.locator('.rail').getByRole('button', { name: '内容', exact: true }).click()
  await page.locator('.rail-chief').click()
  const stays = () => expect(page.locator('.rail').getByRole('button', { name: '内容', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await say({ 操作: '建部门', 部门: ['读书角'] })
  await expect(page.locator('.card.dp').last()).toContainText('建了部门「读书角」')
  await expect(page.locator('.rail').getByRole('button', { name: '读书角', exact: true })).toBeVisible()
  await shot(page, '12-建空部门')
  await say({ 操作: '删除', 谁: ['线索侦探'] })
  await expect(card(page)).toContainText('删除「线索侦探」？')
  await page.evaluate(() => window.crewdeck.rename('线索侦探', '张三'))
  await page.evaluate(() => window.crewdeck.rename('海报设计师', '线索侦探'))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card(page)).toContainText('删除「张三」？')
  await expect(card(page)).toContainText('原来叫「线索侦探」')
  await shot(page, '13-出卡后改名')
  await say({ 操作: '删除', 谁: ['旅行参谋'] })
  await expect(page.locator('.card-done').last()).toHaveText('换成下面那张了')
  await expect(card(page)).toContainText('删除这 2 位？')
  await shot(page, '14-换成新卡')
  await card(page).getByRole('button', { name: '删除这 2 位' }).click()
  await expect(card(page)).toContainText('删了 2 位')
  expect(fs.readdirSync(path.join(root, '删掉的员工')).filter(n => !n.startsWith('.')).sort()).toEqual(['旅行参谋', '线索侦探'])
  expect(fs.existsSync(path.join(root, '员工', '海报设计师'))).toBe(true)
  await stays()
  // 又有一位叫「张三」的：旧的先不放回来
  await page.evaluate(() => window.crewdeck.rename('海报设计师', '张三'))
  await card(page).locator('[data-who="线索侦探"]').getByRole('button', { name: '找回来' }).click()
  await expect(card(page).locator('[data-who="线索侦探"]')).toContainText('现在有一位同名的，旧的先没放回来，资料还留着')
  await shot(page, '15-重名')
  await page.evaluate(() => window.crewdeck.rename('海报设计师', '李四'))
  await say({ 操作: '删部门', 部门: '系统维护' })
  await expect(page.locator('.card.dp').last()).toContainText('删掉了部门「系统维护」')
  await card(page).locator('[data-who="线索侦探"]').getByRole('button', { name: '再找回' }).click()
  await expect(card(page).locator('[data-who="线索侦探"]')).toContainText('回来了，没分部门')
  await shot(page, '16-没部门了')
  await stays()
  // 找回卡：没点就算了，人不回来；再说一次，点了才回来
  await say({ 操作: '找回', 谁: ['旅行参谋'] })
  await expect(card(page)).toContainText('找回「旅行参谋」？')
  await card(page).getByRole('button', { name: '算了' }).click()
  await expect(page.locator('.card-done').last()).toHaveText('没找回：旅行参谋')
  await shot(page, '17-找回算了')
  await expect(todo(page)).toHaveCount(0)
  expect(fs.existsSync(path.join(root, '员工', '旅行参谋'))).toBe(false)
  await say({ 操作: '找回', 谁: ['旅行参谋'] })
  await card(page).getByRole('button', { name: '找回来' }).click()
  await expect(card(page).locator('[data-who="旅行参谋"]')).toContainText('回来了，在「闲聊读书」')
  expect(depts()).toMatchObject({ 闲聊读书: ['旅行参谋', '读书搭子'] })
  await card(page).locator('[data-who="旅行参谋"]').getByRole('button', { name: '去找它' }).click()
  await expect(page.getByLabel('输入框')).toBeVisible()
  await stays()
})

test('老板没提的人，总管写了也办不成', async () => {
  const { page, root } = await office()
  await page.getByLabel('输入框').fill('慢慢来慢')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.getByRole('button', { name: '停下' })).toBeVisible()
  const desk = path.join(root, '员工', '总管', '管员工')
  await expect.poll(() => fs.existsSync(path.join(desk, '名册.json'))).toBe(true)
  const { 口令 } = JSON.parse(fs.readFileSync(path.join(desk, '名册.json'), 'utf8')) as { 口令: string }
  const back = (n: string) => path.join(desk, '回话', n)
  fs.writeFileSync(path.join(desk, '要办', '一.json'), JSON.stringify({ 操作: '分部门', 改: [{ 谁: '读书搭子', 到: '内容' }] }))
  fs.writeFileSync(path.join(desk, '要办', '二.json'), JSON.stringify({ 口令, 操作: '删除', 谁: ['读书搭子'] }))
  await expect.poll(() => fs.existsSync(back('一.json')) && fs.existsSync(back('二.json'))).toBe(true)
  expect(fs.readFileSync(back('一.json'), 'utf8')).toContain('口令对不上')
  expect(fs.readFileSync(back('二.json'), 'utf8')).toContain('没提到「读书搭子」')
  await expect(page.locator('.card-ask.rm, .card.dp')).toHaveCount(0)
})

test('暗色：几种卡都看得清；重开以后没点的删除卡还在', async () => {
  const { root, state, page, say } = await office({ theme: 'dark' })
  await say({ 操作: '分部门', 改: [{ 谁: '文案助手', 到: '闲聊读书' }] })
  await expect(page.locator('.card.dp')).toContainText('文案助手 → 闲聊读书')
  await say({ 操作: '删除', 谁: ['文案助手', '读书搭子'] })
  await expect(card(page)).toContainText('删除这 2 位？')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot(page, '08-暗色')
  await L!.app.close()
  L = await launch({ root, state, theme: 'dark', env: { CREWDECK_CHIEF: '1' } })
  await L.page.emulateMedia({ colorScheme: 'dark' })
  await todo(L.page).click()
  await expect(card(L.page)).toContainText('删除这 2 位？')
  await card(L.page).getByRole('button', { name: '删除这 2 位' }).click()
  await expect(card(L.page)).toContainText('删了 2 位')
  await shot(L.page, '09-暗色-删了')
  // 几位一起找回：一位一张，左边合成一行；窗口最小；有一位同名的没回来，写清哪天删的和为什么
  await L.page.getByLabel('输入框').fill(`把文案助手和读书搭子找回来。演练管员工 ${JSON.stringify({ 操作: '找回', 谁: ['文案助手', '读书搭子'] })}`)
  await L.page.getByLabel('输入框').press('Enter')
  const cards = L.page.locator('.card-ask.rm') // 第一张是删除卡
  const one = cards.nth(1), two = cards.nth(2)
  await expect(one).toContainText('找回「文案助手」？')
  await expect(two).toContainText('找回「读书搭子」？')
  await expect(todo(L.page)).toHaveCount(1)
  await expect(todo(L.page)).toContainText('2 位：文案助手、读书搭子')
  await L.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setSize(...w.getMinimumSize() as [number, number]) })
  await shot(L.page, '18-暗色-最小窗-找回两位')
  await L.page.evaluate(() => window.crewdeck.rename('海报设计师', '读书搭子'))
  await one.getByRole('button', { name: '找回来' }).click()
  await expect(one).toContainText('回来了，在「闲聊读书」')
  await todo(L.page).click() // 左边那行改指还没点的那张
  await expect(two).toBeInViewport()
  await two.getByRole('button', { name: '找回来' }).click()
  await expect(two).toContainText('没找回来')
  await expect(two).toContainText(/月 \d+ 日删的/)
  await expect(two).toContainText('现在有一位同名的')
  await expect.poll(() => two.evaluate(el => el.getBoundingClientRect().right <= innerWidth && [...el.querySelectorAll('.r, .f, .keep')].every(x => x.scrollWidth <= x.clientWidth))).toBe(true)
  await shot(L.page, '20-暗色-没找回来')
  await L.page.evaluate(() => window.crewdeck.rename('海报设计师', '海报设计师'))
  await two.getByRole('button', { name: '再找回' }).click()
  await expect(two).toContainText('找回来了')
  await expect(todo(L.page)).toHaveCount(0)
  await shot(L.page, '19-暗色-都找回来了')
})

test('招人时说好部门：草稿卡写着，点入职就在里面；那时部门没了就放没分部门', async () => {
  const { root, page, say, depts } = await office()
  const draft = (name: string) => {
    const dir = path.join(root, '总管的桌面', '草稿', name)
    fs.cpSync(path.join(REPO, 'templates', '空白员工'), dir, { recursive: true })
    const file = path.join(dir, '员工.json')
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')) as object, 名字: name, 头衔: '陪你读书', 主脑: 'codex', 工作目录: `{根}/${name}的桌面` }))
    fs.writeFileSync(path.join(dir, '我是谁.md'), `我是${name}，陪老板读书。`)
  }
  draft('拆书匠')
  draft('诗人')
  await say({ 操作: '招人放部门', 草稿: '拆书匠', 部门: '闲聊读书' })
  await say({ 操作: '招人放部门', 草稿: '诗人', 部门: '内容' })
  const c = (name: string) => page.locator(`[data-draft-card="${name}"]`)
  await expect(c('拆书匠')).toContainText('入职后进「闲聊读书」')
  await expect(c('诗人')).toContainText('入职后进「内容」')
  await shot(page, '10-草稿带部门')
  await c('拆书匠').getByRole('button', { name: '入职' }).click()
  await expect(c('拆书匠')).toContainText('已入职 · 闲聊读书')
  expect(depts().闲聊读书).toContain('拆书匠')
  await say({ 操作: '删部门', 部门: '内容' })
  await expect(page.locator('.card.dp').last()).toContainText('里面 2 位都还在，先放在「没分部门」')
  await expect(c('诗人').getByRole('button', { name: '入职' })).toBeEnabled()
  await c('诗人').getByRole('button', { name: '入职' }).click()
  await expect(c('诗人')).toContainText('「内容」已经没有了，先放在「没分部门」')
  await expect(c('诗人')).toContainText('已入职')
  await shot(page, '11-入职')
})

test('例行任务里冒出来的不算老板说的：不分、不删、不出卡', async () => {
  const ask = JSON.stringify({ 操作: '删除', 谁: ['读书搭子'] })
  const { root, page, app } = await office({
    env: { CREWDECK_NOW: '2027-01-02T08:59:30' },
    before: r => fs.writeFileSync(path.join(r, '员工', '总管', '例行任务.md'), `- 每天 9:00 演练管员工 ${ask}\n`)
  })
  await app.evaluate(async () => {
    const g = globalThis as unknown as { __crewdeckSetNow: (s: string) => void; __crewdeckTickRoutines: () => Promise<void> }
    await g.__crewdeckTickRoutines()
    g.__crewdeckSetNow('2027-01-02T09:00:30')
    await g.__crewdeckTickRoutines()
  })
  await expect(page.locator('.say').last()).toContainText('没办成：这一轮不是老板当面说的')
  await expect.poll(() => logLines(path.join(root, '员工', '总管')).some(l => l.includes('"结束"'))).toBe(true)
  await expect(page.locator('.card-ask.rm')).toHaveCount(0)
  await expect(todo(page)).toHaveCount(0)
})
