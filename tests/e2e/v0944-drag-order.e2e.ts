import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { rootKey } from '../../src/main/paths'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// #43：侧栏员工上下拖动换位置。总管固定最上，单击照常选中，重开还是新顺序。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

function seed(folders: string[], extra: Record<string, string> = {}) {
  const root = tmp('root')
  const state = tmp('state')
  for (const n of folders) {
    seedEmployee(root, n, config({ 名字: n }), `我是${n}。`)
    acceptGuard({ root, state }, n)
  }
  return { root, state, env: { CREWDECK_CHIEF: '1', ...extra } }
}

const rowIds = (page: Page) =>
  page.locator('.list .row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-emp') ?? ''))

/**
 * 记下松手那一刻该落在哪：照侧栏判落点同一套规则（指针在名单上沿以上落在看得见的第一行前；在下沿以下落在看得见的最后一行后；
 * 在名单里按指针在哪一行中线上下，夹在看得见的范围里）。拖到上下边时名单会自己滚，机器一忙，拖之前量的那一行到松手时早换了；
 * 松手后侧栏重排又可能跟着滚一下，所以只认松手那一刻。交回「落在谁前面」「落在谁后面」（按拖之前的顺序）。
 */
async function watchRelease(page: Page) {
  await page.evaluate(() => {
    window.addEventListener('pointerup', (e) => {
      const list = document.querySelector('.list')!
      const lr = list.getBoundingClientRect()
      const rows = [...list.querySelectorAll('.row')]
      const boxes = rows.map((r) => r.getBoundingClientRect())
      const first = boxes.findIndex((b) => b.bottom > lr.top)
      let last = -1
      boxes.forEach((b, i) => { if (b.top < lr.bottom) last = i })
      let over = rows.length
      if (e.clientY < lr.top) over = first
      else if (e.clientY >= lr.bottom) over = last + 1
      else {
        const hit = boxes.findIndex((b) => e.clientY < b.top + b.height / 2)
        over = Math.min(Math.max(hit < 0 ? rows.length : hit, first), last + 1)
      }
      const id = (i: number) => rows[i]?.getAttribute('data-emp') ?? undefined
      ;(window as unknown as { __atUp?: { before?: string; after?: string } }).__atUp = { before: id(over), after: id(over - 1) }
    }, { capture: true, once: true })
  })
  return async () => (await page.evaluate(() => (window as unknown as { __atUp?: { before?: string; after?: string } }).__atUp))!
}

/** 等侧栏排好：拖的那个人紧挨在松手那一刻算出的落点上。 */
async function expectLanded(page: Page, src: string, at: { before?: string; after?: string }) {
  await expect.poll(async () => {
    const now = await rowIds(page)
    if (at.before && at.before !== src) return now.indexOf(at.before) - now.indexOf(src)
    return now.indexOf(src) - now.indexOf(at.after!)
  }, { message: `${src} 要落在 ${at.after ?? '最前'} 和 ${at.before ?? '最后'} 之间` }).toBe(1)
}

async function dragRow(page: Page, row: ReturnType<Page['locator']>, toY: number) {
  const box = (await row.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 12, { steps: 2 }) // 超过 4 像素才算拖
  await page.mouse.move(x, toY, { steps: 8 })
  await page.mouse.up()
}

test('V1 把第 3 位拖到第 1 位：侧栏顺序当场变，记进员工顺序.json，重开还是新顺序', async () => {
  const s = seed(['甲', '乙', '丙'])
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.list .row').first().waitFor()
  const before = await rowIds(page)
  expect(before).toHaveLength(3)
  const want = [before[2]!, before[0]!, before[1]!]

  const firstBox = (await page.locator('.list .row').first().boundingBox())!
  await dragRow(page, page.locator('.list .row').nth(2), firstBox.y + 2)
  await expect.poll(() => rowIds(page)).toEqual(want)

  // 主进程那份记录也变了（总管也在记录里，排最前）
  const saved = JSON.parse(fs.readFileSync(path.join(s.state, '员工顺序.json'), 'utf8')) as Record<string, unknown>
  const chiefId = (await page.locator('.chief').getAttribute('data-emp'))!
  expect(saved[rootKey({ root: s.root, state: s.state })]).toEqual([chiefId, ...want])

  // 关掉重开
  await L.app.close()
  L = undefined
  L = await launch({ root: s.root, state: s.state, env: s.env })
  await expect.poll(() => rowIds(L!.page)).toEqual(want)
})

test('V2 总管拖不动；员工也拖不到总管上面', async () => {
  const s = seed(['甲', '乙', '丙'])
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.list .row').first().waitFor()
  const before = await rowIds(page)

  // 拖总管到底下：它不接拖动，顺序一点不变
  const chief = page.locator('.chief')
  const chiefBox = (await chief.boundingBox())!
  const secondBox = (await page.locator('.list .row').nth(1).boundingBox())!
  await page.mouse.move(chiefBox.x + chiefBox.width / 2, chiefBox.y + chiefBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(chiefBox.x + chiefBox.width / 2, secondBox.y + secondBox.height / 2, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => rowIds(page)).toEqual(before)

  // 把第 2 位拖到总管身上：插到员工列表最上面，总管仍在它上面
  await dragRow(page, page.locator('.list .row').nth(1), chiefBox.y + chiefBox.height / 2)
  await expect.poll(() => rowIds(page)).toEqual([before[1]!, before[0]!, before[2]!])
  const afterChiefBox = (await chief.boundingBox())!
  const firstRowBox = (await page.locator('.list .row').first().boundingBox())!
  expect(afterChiefBox.y + afterChiefBox.height).toBeLessThanOrEqual(firstRowBox.y)
})

test('V3 单击（不拖）还是照常选中员工', async () => {
  const s = seed(['甲', '乙', '丙'])
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  const before = await rowIds(page)
  await page.locator(`.list .row[data-emp="${before[1]}"]`).click()
  await expect(page.locator(`.list .row[data-emp="${before[1]}"]`)).toHaveClass(/sel/)
  await expect(page.locator('.pill')).toContainText(before[1]!)
  expect(await rowIds(page)).toEqual(before)
})

test('V4 新入职的排最后，不打乱拖好的顺序', async () => {
  const s = seed(['甲', '乙', '丙'])
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.list .row').first().waitFor()
  const before = await rowIds(page)
  const want = [before[2]!, before[0]!, before[1]!]
  const firstBox = (await page.locator('.list .row').first().boundingBox())!
  await dragRow(page, page.locator('.list .row').nth(2), firstBox.y + 2)
  await expect.poll(() => rowIds(page)).toEqual(want)

  seedEmployee(s.root, '戊', config({ 名字: '戊' }), '我是戊。')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => rowIds(page)).toEqual([...want, '戊'])
})

test('V5 深色下拖动：落点线用深色的主色', async () => {
  const s = seed(['甲', '乙', '丙'], { CREWDECK_THEME: 'dark' })
  L = await launch({ root: s.root, state: s.state, theme: 'dark', env: s.env })
  const { page } = L
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('.list .row').first().waitFor()
  const third = page.locator('.list .row').nth(2)
  const box = (await third.boundingBox())!
  const firstBox = (await page.locator('.list .row').first().boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, firstBox.y + 2, { steps: 8 })
  await expect(page.locator('.drop-line')).toBeVisible()
  const line = await page.locator('.drop-line').evaluate((el) => getComputedStyle(el).backgroundColor)
  expect(line).toBe('rgb(45, 212, 191)')
  await page.mouse.up()
})

test('V6 拖到侧栏右边松手算取消；按 Esc 也取消，都不存顺序', async () => {
  const s = seed(['甲', '乙', '丙'])
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.list .row').first().waitFor()
  const before = await rowIds(page)
  const orderFile = path.join(s.state, '员工顺序.json')
  const saved = fs.readFileSync(orderFile, 'utf8')
  const sideBox = (await page.locator('.side').boundingBox())!

  // 拖到右边对话区松手：取消
  const second = (await page.locator('.list .row').nth(1).boundingBox())!
  const first = (await page.locator('.list .row').first().boundingBox())!
  await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2)
  await page.mouse.down()
  await page.mouse.move(sideBox.x + sideBox.width + 200, first.y + 2, { steps: 8 })
  await expect(page.locator('.drop-line')).toHaveCount(0)
  await page.mouse.up()
  await expect.poll(() => rowIds(page)).toEqual(before)
  expect(fs.readFileSync(orderFile, 'utf8')).toBe(saved)

  // 拖动中按 Esc：取消
  const third = (await page.locator('.list .row').nth(2).boundingBox())!
  const top = (await page.locator('.list .row').first().boundingBox())!
  await page.mouse.move(third.x + third.width / 2, third.y + third.height / 2)
  await page.mouse.down()
  await page.mouse.move(third.x + third.width / 2, top.y + 2, { steps: 8 })
  await expect(page.locator('.drop-line')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.drop-line')).toHaveCount(0)
  await page.mouse.up()
  await expect.poll(() => rowIds(page)).toEqual(before)
  expect(fs.readFileSync(orderFile, 'utf8')).toBe(saved)
})

test('V8 滚到中段拖到列表顶缘/总管身上：插在看得见的第一行前面，不插到看不见的行', async () => {
  const folders = Array.from({ length: 20 }, (_, i) => `员工${String(i + 1).padStart(2, '0')}`)
  const s = seed(folders)
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  const rows = page.locator('.list .row')
  const list = page.locator('.list')
  await rows.first().waitFor()
  const rowH = (await rows.first().boundingBox())!.height
  await list.evaluate((el, top) => {
    el.scrollTop = top
  }, rowH * 4)
  await page.waitForTimeout(60)
  const lr = (await list.boundingBox())!
  const boxes = await rows.evaluateAll((rs) =>
    rs.map((r) => {
      const b = r.getBoundingClientRect()
      return { id: r.getAttribute('data-emp')!, top: b.top, bottom: b.bottom }
    })
  )
  const firstVisible = boxes.find((b) => b.bottom > lr.y + 1)!
  const firstIndex = boxes.indexOf(firstVisible)
  const src = boxes[firstIndex + 2]!
  await page.mouse.move((await rows.nth(firstIndex + 2).boundingBox())!.x + 100, src.top + 20)
  await page.mouse.down()
  await page.mouse.move((await rows.nth(firstIndex + 2).boundingBox())!.x + 100, lr.y - 40, { steps: 8 })
  await expect(page.locator('.drop-line')).toBeVisible()
  // 机器忙时松手会晚一点：这段时间名单照常自己往上滚，看得见的第一行会换，所以按松手那一刻的画面判
  await page.waitForTimeout(150)
  const atUp = await watchRelease(page)
  await page.mouse.up()
  // 指针在名单上沿以上：落在松手那一刻看得见的第一行前面（没插进看不见的行）
  await expectLanded(page, src.id, await atUp())
})

test('V9 拖起员工后按 Esc、在原行上松手：取消排序，也不选中它', async () => {
  const s = seed(['甲', '乙', '丙'])
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  await page.locator('.list .row').first().waitFor()
  const before = await rowIds(page)
  const pill = await page.locator('.pill').textContent()
  // 主窗口的 Esc 监听在冒泡阶段：装一个同样的监听，确认拖动的 Esc 不会传下去（不会顺手关掉文件卡）
  await page.evaluate(() => {
    ;(window as unknown as { __esc?: number }).__esc = 0
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') (window as unknown as { __esc?: number }).__esc = ((window as unknown as { __esc?: number }).__esc ?? 0) + 1
    })
  })
  const box = (await page.locator('.list .row').nth(1).boundingBox())!
  const x = box.x + box.width / 2
  await page.mouse.move(x, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, box.y + box.height / 2 - 30, { steps: 4 })
  await expect(page.locator('.drop-line')).toBeVisible()
  await page.mouse.move(x, box.y + box.height / 2, { steps: 4 })
  await page.keyboard.press('Escape')
  await expect(page.locator('.drop-line')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __esc?: number }).__esc)).toBe(0)
  await page.mouse.up()
  await expect.poll(() => rowIds(page)).toEqual(before)
  await expect(page.locator('.pill')).toHaveText(pill ?? '')
  await expect(page.locator(`.list .row[data-emp="${before[1]}"]`)).not.toHaveClass(/sel/)
})

test('V10 拖到列表底缘和再往下一点：落点一致，都插在最后一个看得见的人后面', async () => {
  for (const dy of [-2, 30]) {
    const folders = Array.from({ length: 20 }, (_, i) => `员工${String(i + 1).padStart(2, '0')}`)
    const s = seed(folders)
    L = await launch({ root: s.root, state: s.state, env: s.env })
    const { page } = L
    const rows = page.locator('.list .row')
    const list = page.locator('.list')
    await rows.first().waitFor()
    const rowH = (await rows.first().boundingBox())!.height
    await list.evaluate((el, top) => {
      el.scrollTop = top
    }, rowH * 6)
    await page.waitForTimeout(60)
    const lr = (await list.boundingBox())!
    const boxes = await rows.evaluateAll((rs) =>
      rs.map((r) => {
        const b = r.getBoundingClientRect()
        return { id: r.getAttribute('data-emp')!, top: b.top, bottom: b.bottom }
      })
    )
    const lastIndex = boxes.findLastIndex((b) => b.top < lr.y + lr.height - 1)
    const srcIndex = Math.max(0, lastIndex - 2)
    const src = boxes[srcIndex]!
    const srcBox = (await rows.nth(srcIndex).boundingBox())!
    const x = srcBox.x + srcBox.width / 2
    await page.mouse.move(x, srcBox.y + srcBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, lr.y + lr.height + dy, { steps: 8 })
    await expect(page.locator('.drop-line')).toBeVisible()
    // 机器忙时松手会晚一点：这段时间名单照常自己往下滚，看得见的最后一行会换，所以按松手那一刻的画面判
    await page.waitForTimeout(150)
    const atUp = await watchRelease(page)
    await page.mouse.up()
    // 拖到名单下面：落在松手那一刻看得见的最后一个人后面；拖到底缘里面 2 像素时指针还在名单里，
    // 自己滚过之后最后一行可能只露出一截，就按指针在它中线上下落在它前面或后面——都不插进看不见的行
    await expectLanded(page, src.id, await atUp())
    await L.app.close()
    L = undefined
  }
})

test('V11 拖到边上再横着移出侧栏：停止自动滚，松手也不保存', async () => {
  const folders = Array.from({ length: 20 }, (_, i) => `员工${String(i + 1).padStart(2, '0')}`)
  const s = seed(folders)
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  const rows = page.locator('.list .row')
  const list = page.locator('.list')
  await rows.first().waitFor()
  const before = await rowIds(page)
  await list.evaluate((el) => {
    el.scrollTop = 300
  })
  await page.waitForTimeout(60)
  const lr = (await list.boundingBox())!
  const sideBox = (await page.locator('.side').boundingBox())!
  const src = (await rows.nth(5).boundingBox())!
  const x = src.x + src.width / 2
  await page.mouse.move(x, src.y + src.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, lr.y + 5, { steps: 8 })
  await expect(page.locator('.drop-line')).toBeVisible()
  await page.waitForTimeout(120) // 贴住上缘，自动滚起来
  const scrolled = await list.evaluate((el) => el.scrollTop)
  expect(scrolled).toBeLessThan(300)
  await page.mouse.move(sideBox.x + sideBox.width + 200, lr.y + 5, { steps: 8 })
  await expect(page.locator('.drop-line')).toHaveCount(0)
  await page.waitForTimeout(80)
  const frozen = await list.evaluate((el) => el.scrollTop)
  await page.waitForTimeout(300)
  expect(await list.evaluate((el) => el.scrollTop)).toBe(frozen)
  await page.mouse.up()
  await expect.poll(() => rowIds(page)).toEqual(before)
})

test('V7 拖动中滚轮滚动：提示线跟着指针走，松手存的也是同一个位置', async () => {
  const folders = Array.from({ length: 20 }, (_, i) => `员工${String(i + 1).padStart(2, '0')}`)
  const s = seed(folders)
  L = await launch({ root: s.root, state: s.state, env: s.env })
  const { page } = L
  const rows = page.locator('.list .row')
  await rows.first().waitFor()
  const before = await rowIds(page)
  const from = before[3]!
  const src = (await rows.nth(3).boundingBox())!
  const at = (await rows.nth(6).boundingBox())!
  const x = src.x + src.width / 2
  const pointerY = at.y + at.height / 2
  await page.mouse.move(x, src.y + src.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, pointerY, { steps: 8 })
  const lineBefore = (await page.locator('.drop-line').boundingBox())!
  await page.mouse.wheel(0, 120)
  await page.waitForTimeout(120)
  const after = await rows.evaluateAll((rs) =>
    rs.map((r) => {
      const b = r.getBoundingClientRect()
      return { id: r.getAttribute('data-emp')!, top: b.top, bottom: b.bottom }
    })
  )
  const rowH = after[0]!.bottom - after[0]!.top
  const lineAfter = (await page.locator('.drop-line').boundingBox())!
  // 提示线还在指针所在那一行附近，没有跟着旧的那一行滚走
  expect(Math.abs(lineAfter.y - lineBefore.y)).toBeLessThan(rowH + 10)
  expect(lineAfter.y).toBeGreaterThan(pointerY - rowH - 4)
  expect(lineAfter.y).toBeLessThan(pointerY + rowH)
  // 松手后拖的那位就插在提示线指着的那一行前面
  const target = after.find((r) => Math.abs(r.top - lineAfter.y) <= 2)
  await page.mouse.up()
  await expect.poll(() => rowIds(page)).not.toEqual(before)
  const now = await rowIds(page)
  expect(now.indexOf(from)).toBeGreaterThan(-1)
  if (target) expect(now.indexOf(from) + 1).toBe(now.indexOf(target.id))
})
