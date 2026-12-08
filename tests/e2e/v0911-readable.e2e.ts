import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { acceptGuard } from '../../src/main/employees/guard'
import { config, launch, seedEmployee, tmp, type Launched } from './helpers'

// 0.9.11（#56）：员工回复更好读——圆点、行距/段距、标题、表格，以及每两条员工话之间一行可点开的步骤灰字。

let L: Launched | undefined
test.afterEach(async () => {
  await L?.app.close().catch(() => undefined)
  L = undefined
})

const T = (min: number) => new Date(Date.now() - min * 60000).toISOString()

async function setup(lines: unknown[] = [], opts: { theme?: 'light' | 'dark'; brain?: 'codex' | 'dsh' } = {}) {
  const root = tmp('root')
  const state = tmp('state')
  seedEmployee(
    root,
    '甲',
    config({
      名字: '甲员工',
      主脑: opts.brain ?? 'codex',
      能换成: opts.brain === 'dsh' ? ['codex'] : ['dsh'],
      工作目录: '{根}/项目'
    }),
    '我是甲员工。',
    lines
  )
  fs.mkdirSync(path.join(root, '项目'), { recursive: true })
  acceptGuard({ root, state }, '甲')
  L = await launch({ root, state, ...(opts.theme ? { theme: opts.theme } : {}) })
  await L.page.locator('.row[data-emp="甲"]').click()
  return L
}

/** 把页面上的 CSS 变量换算成浏览器算出来的颜色，好跟 computed style 比。 */
async function colorVar(page: Page, name: string) {
  return page.evaluate((name) => {
    const d = document.createElement('div')
    d.style.color = `var(${name})`
    document.body.appendChild(d)
    const c = getComputedStyle(d).color
    d.remove()
    return c
  }, name)
}

const logText = (page: Page) => page.locator('.log').innerText()

test('R1～R10 对话里的话：圆点、缩进、行高、段距、列表、标题、链接、代码、表格；文件卡不受影响', async () => {
  const file = path.join(tmp('doc'), '说明.md')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '# 文件卡\n\n| 甲 | 乙 | 丙 | 丁 | 戊 | 己 |\n|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 |\n\n正文\n')
  const rich = [
    '# 一',
    '## 二',
    '### 三',
    '',
    `第一段 **重点** 和 [链接](https://example.test) 及 \`代码\`。`,
    '',
    '- 项一',
    '- 项二',
    '  - 子项',
    '',
    '表格前的一段。',
    '',
    '| 第一列表头很长很长很长很长很长很长很长很长 | 第二列 | 第三列 | 第四列 | 第五列 |',
    '| --- | --- | --- | --- | --- |',
    '| 很长很长的第一列内容不能折行，很长很长的第一列内容不能折行，很长很长的第一列内容不能折行 | 值二 | 值三 | 值四 | 值五 |',
    '',
    '```',
    'const a = 1',
    '```',
    '',
    '最后一段。'
  ].join('\n')
  const { page, app } = await setup([
    { 序号: 1, 时间: T(6), 类: '你', 内容: '看看排版' },
    { 序号: 2, 时间: T(6), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(5), 类: '员工', 内容: rich },
    { 序号: 4, 时间: T(5), 类: '员工', 内容: `第二条话，见 [说明.md](${file})。` },
    { 序号: 5, 时间: T(5), 类: '标记', 内容: '结束' }
  ])
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(760, 760))
  const say = page.locator('.log .say.md').first()
  await expect(say).toBeVisible()
  await page.waitForTimeout(300) // 淡入动画跑完再量位置

  // R1 圆点：7px、正文色、左边 2px；话整体缩进 20px
  const text = await colorVar(page, '--text')
  expect(await say.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('20px')
  expect(await say.evaluate((el) => getComputedStyle(el).position)).toBe('relative')
  const dot = await say.evaluate((el) => {
    const s = getComputedStyle(el, '::before')
    return { w: s.width, h: s.height, left: s.left, bg: s.backgroundColor, radius: s.borderRadius }
  })
  expect(dot).toMatchObject({ w: '7px', h: '7px', left: '2px', bg: text, radius: '50%' })

  // R2 重点：600、正文色
  const strong = say.locator('strong').first()
  expect(await strong.evaluate((el) => getComputedStyle(el).fontWeight)).toBe('600')
  expect(await strong.evaluate((el) => getComputedStyle(el).color)).toBe(await say.evaluate((el) => getComputedStyle(el).color))

  // R3 小标题：#/##/### 都是 15px、600、正文色；第一个标题上边距 0
  for (const tag of ['h3', 'h4', 'h5']) {
    const h = say.locator(tag).first()
    expect(await h.evaluate((el) => getComputedStyle(el).fontSize)).toBe('15px')
    expect(await h.evaluate((el) => getComputedStyle(el).fontWeight)).toBe('600')
    expect(await h.evaluate((el) => getComputedStyle(el).color)).toBe(await say.evaluate((el) => getComputedStyle(el).color))
    expect(await h.evaluate((el) => getComputedStyle(el).marginBottom)).toBe('6px')
  }
  expect(await say.locator('h3').evaluate((el) => getComputedStyle(el).marginTop)).toBe('0px')
  expect(await say.locator('h4').evaluate((el) => getComputedStyle(el).marginTop)).toBe('20px')
  expect(await say.locator('h5').evaluate((el) => getComputedStyle(el).marginTop)).toBe('20px')

  // R4 链接：主色、没有下划线
  expect(await colorVar(page, '--accent')).toBe(await say.locator('a').first().evaluate((el) => getComputedStyle(el).color))
  expect(await say.locator('a').first().evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('none')

  // R5 行内代码、代码块：灰底、等宽、不是主色
  const bubble = await colorVar(page, '--bubble')
  const accent = await colorVar(page, '--accent')
  expect(await say.locator('code').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(bubble)
  expect(await say.locator('code').evaluate((el) => getComputedStyle(el).color)).not.toBe(accent)
  expect(await say.locator('code').evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Mono')
  expect(await say.locator('pre').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(bubble)

  // R6 行高 1.7
  const lh = await say.evaluate((el) => {
    const s = getComputedStyle(el)
    return parseFloat(s.lineHeight) / parseFloat(s.fontSize)
  })
  expect(lh).toBeCloseTo(1.7, 2)

  // R7 段落/列表/表格之间 12px；最后一块下边距 0；代码块仍是 8px
  expect(await say.locator('p').first().evaluate((el) => getComputedStyle(el).marginBottom)).toBe('12px')
  expect(await say.locator('p').last().evaluate((el) => getComputedStyle(el).marginBottom)).toBe('0px')
  expect(await say.locator('ul').first().evaluate((el) => getComputedStyle(el).marginBottom)).toBe('12px')
  expect(await say.locator('.table-wrap').evaluate((el) => getComputedStyle(el).marginBottom)).toBe('12px')
  expect(await say.locator('pre').evaluate((el) => getComputedStyle(el).marginBottom)).toBe('8px')
  const gap = await say.evaluate((el) => {
    const p = [...el.querySelectorAll(':scope > p')].find((x) => x.textContent === '表格前的一段。')!
    const wrap = el.querySelector(':scope > .table-wrap')!
    return wrap.getBoundingClientRect().top - p.getBoundingClientRect().bottom
  })
  expect(gap).toBeCloseTo(12, 0)

  // R8 列表项上下 4px；里层列表下边距 0
  expect(await say.locator('li').first().evaluate((el) => getComputedStyle(el).marginTop)).toBe('4px')
  expect(await say.locator('li').first().evaluate((el) => getComputedStyle(el).marginBottom)).toBe('4px')
  expect(await say.locator('li > ul').evaluate((el) => getComputedStyle(el).marginBottom)).toBe('0px')

  // R9 相邻两条员工话之间 16px（列表 gap 10 + 话之间 6）
  const second = page.locator('.log .say.md').nth(1)
  expect(await second.evaluate((el) => getComputedStyle(el).marginTop)).toBe('6px')
  expect(await page.locator('.log-in').evaluate((el) => getComputedStyle(el).gap)).toBe('10px')
  const between = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.log-in > .say.md')]
    return all[1]!.getBoundingClientRect().top - all[0]!.getBoundingClientRect().bottom
  })
  expect(between).toBeCloseTo(16, 0)

  // R10 表格每列都有 6em 下限，字多的列自己折行；宽表在窄窗口仍可横向滚
  expect(await say.locator('th').first().evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('normal')
  expect(await say.locator('td').first().evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('normal')
  const colLower = 6 * 13 // .say.md 表格字号 13px
  for (const w of await say.locator('th').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))) {
    expect(w).toBeGreaterThanOrEqual(colLower - 0.5)
  }
  expect(await say.locator('.table-wrap').evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto')

  // 文件卡（不在 .log 里）：没有圆点、padding 还是原来的 0
  await page.locator('.card.deliver').first().getByRole('button', { name: /打开/ }).click()
  const card = page.getByRole('complementary', { name: '文件卡' })
  await expect(card).toContainText('说明.md')
  const fc = card.locator('.fc-body .say.md').first()
  expect(await fc.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('0px')
  expect(await fc.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none')
  // 文件卡里的六列表格仍是原来的宽度：不套对话里新加的 6em 最小列宽，不凭空多出横向滚
  const fit = await fc.locator('.table-wrap').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }))
  expect(fit.sw).toBeLessThanOrEqual(fit.cw + 1)
  expect(await fc.locator('th').first().evaluate((el) => getComputedStyle(el).minWidth)).not.toBe('78px')
})

test('R10b 两列表格左列字多：自己折行，右列不再挤成一字宽；列很多时窄窗口照旧横向滚', async () => {
  const { page, app } = await setup([
    { 序号: 1, 时间: T(6), 类: '你', 内容: '这个表格格式有问题吧' },
    {
      序号: 2,
      时间: T(5),
      类: '员工',
      内容: [
        '| 情况 | 怎么办 |',
        '|---|---|',
        '| 员工交来的本机网页在 Crewdeck 自带的小窗里打开，窗口把脚本关掉了，按钮、筛选、折叠都不动 | 用系统默认浏览器打开 |',
        '| 对话里的表格右列被挤成一字宽，右边的字一个字一个字往下排 | 每列留最小宽度 |',
        '',
        '| 甲 | 乙 | 丙 | 丁 | 戊 | 己 | 庚 | 辛 | 壬 | 癸 | 子 | 丑 |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|',
        '| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |'
      ].join('\n')
    }
  ])
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1000, 760))
  const say = page.locator('.log .say.md').last()
  await expect(say).toBeVisible()
  await page.waitForTimeout(300)
  const wraps = say.locator('.table-wrap')
  await expect(wraps).toHaveCount(2)
  const colLower = 6 * 13
  // 右列有 6em 下限：不再一个字宽
  const heads = await wraps.first().locator('th').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))
  expect(heads).toHaveLength(2)
  for (const w of heads) expect(w).toBeGreaterThanOrEqual(colLower - 0.5)
  // 左列字多的那格自己折行（高度超过一行），右列也不排成一字一行
  const left = await wraps.first().locator('td').first().evaluate((el) => {
    const s = getComputedStyle(el)
    return { w: el.getBoundingClientRect().width, lines: el.getBoundingClientRect().height / parseFloat(s.lineHeight) }
  })
  expect(left.lines).toBeGreaterThan(1.5)
  const right = await wraps.first().locator('td').nth(1).evaluate((el) => {
    const s = getComputedStyle(el)
    return { w: el.getBoundingClientRect().width, lines: el.getBoundingClientRect().height / parseFloat(s.lineHeight) }
  })
  expect(right.w).toBeGreaterThanOrEqual(colLower - 0.5)
  expect(right.lines).toBeLessThan(4)
  // 列很多：表格比窗口宽，包着它的那一格照旧能横向滚
  expect(await wraps.nth(1).evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto')
  const scroll = await wraps.nth(1).evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }))
  expect(scroll.sw).toBeGreaterThan(scroll.cw)
})

test('R1b 首块是列表、代码块、表格时，圆点仍对齐第一行文字', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(6), 类: '你', 内容: '看看圆点' },
    { 序号: 2, 时间: T(6), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(5), 类: '员工', 内容: '- 第一项\n- 第二项' },
    { 序号: 4, 时间: T(5), 类: '员工', 内容: '```\nconst a = 1\n```' },
    { 序号: 5, 时间: T(5), 类: '员工', 内容: '| 表头 | 值 |\n| --- | --- |\n| 甲 | 乙 |' },
    { 序号: 6, 时间: T(5), 类: '标记', 内容: '结束' }
  ])
  await expect(page.locator('.log .say.md')).toHaveCount(3)
  await page.waitForTimeout(300)
  const aligned = await page.locator('.log .say.md').evaluateAll((els) =>
    els.map((el) => {
      const first = el.firstElementChild as HTMLElement
      const dot = getComputedStyle(el, '::before')
      let top = first.getBoundingClientRect().top
      let lh = parseFloat(getComputedStyle(first).lineHeight)
      let block = first.tagName
      if (first.tagName === 'UL' || first.tagName === 'OL') {
        const li = first.querySelector('li') as HTMLElement
        top = li.getBoundingClientRect().top
        lh = parseFloat(getComputedStyle(li).lineHeight)
        block = 'LI'
      } else if (first.tagName === 'PRE') {
        const cs = getComputedStyle(first)
        top += parseFloat(cs.paddingTop)
        lh = parseFloat(cs.lineHeight)
      } else if (first.classList.contains('table-wrap')) {
        const th = first.querySelector('th') as HTMLElement
        const cs = getComputedStyle(th)
        top = th.getBoundingClientRect().top + parseFloat(cs.paddingTop)
        lh = parseFloat(cs.lineHeight)
        block = 'TH'
      }
      return { block, dot: parseFloat(dot.top) + 3.5, line: top - el.getBoundingClientRect().top + lh / 2 }
    })
  )
  for (const x of aligned) expect(Math.abs(x.dot - x.line)).toBeLessThan(1.2)
})

test('R11～R15 每两条员工话之间一行可点开的灰字：种类计数、进度段不出、总用时只挂最后一行', async () => {
  const lines: unknown[] = [
    { 序号: 1, 时间: T(20), 类: '你', 内容: '开始干吧' },
    { 序号: 2, 时间: T(20), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(20), 类: '过程', 内容: { 种类: '进度', 标题: '先看看' } },
    { 序号: 4, 时间: T(20), 类: '过程', 内容: { 种类: '命令', 标题: 'npm test', 结果: '成功', 步骤号: 'a' } },
    { 序号: 5, 时间: T(19), 类: '员工', 内容: '第一段说完了。' },
    { 序号: 6, 时间: T(19), 类: '过程', 内容: { 种类: '进度', 标题: '看看改成什么样' } },
    { 序号: 7, 时间: T(19), 类: '过程', 内容: { 种类: '改文件', 标题: '/项目/a.txt', 结果: '成功', 步骤号: 'b' } },
    { 序号: 8, 时间: T(19), 类: '过程', 内容: { 种类: '读文件', 标题: '/项目/b.txt', 结果: '成功', 步骤号: 'c' } },
    { 序号: 9, 时间: T(19), 类: '过程', 内容: { 种类: '其他', 标题: '查了文档', 结果: '成功', 步骤号: 'd' } },
    { 序号: 10, 时间: T(19), 类: '过程', 内容: { 种类: '命令', 标题: 'npm run check', 结果: '成功', 步骤号: 'e', 输出: 'check ok' } },
    { 序号: 11, 时间: T(19), 类: '员工', 内容: '第二段说完了。' },
    { 序号: 12, 时间: T(19), 类: '过程', 内容: { 种类: '命令', 标题: 'npm run build', 结果: '成功', 步骤号: 'f' } },
    { 序号: 13, 时间: T(19), 类: '员工', 内容: '第三段说完了。' },
    { 序号: 14, 时间: T(19), 类: '过程', 内容: { 种类: '进度', 标题: '收个尾' } },
    { 序号: 15, 时间: T(19), 类: '员工', 内容: '只剩最后一步。' },
    { 序号: 16, 时间: T(19), 类: '过程', 内容: { 种类: '命令', 标题: 'npm run lint', 结果: '成功', 步骤号: 'g' } },
    { 序号: 17, 时间: T(19), 类: '标记', 内容: '结束' }
  ]
  const { page } = await setup(lines)
  const steps = page.locator('.steps')
  await expect(steps).toHaveCount(4)
  expect(await logText(page)).not.toContain('干了')
  expect(await logText(page)).not.toContain('记了')

  // R11 四行落在四段位置：话①前、①②之间、②③之间、④后；③④之间只有进度，不出行
  const seq = await page.locator('.log-in > *').evaluateAll((els) =>
    els
      .map((e) => (e.classList.contains('who') ? 'who' : e.classList.contains('steps') ? 'steps' : e.matches('.say.md') ? 'say' : e.classList.contains('me') ? 'me' : ''))
      .filter(Boolean)
  )
  expect(seq).toEqual(['me', 'who', 'steps', 'say', 'steps', 'say', 'steps', 'say', 'say', 'steps'])

  // R14 种类计数；R15 只有最后一行带用时
  await expect(steps.locator('summary')).toHaveText([
    '跑了 1 条命令',
    '跑了 1 条命令，改了 1 个文件，读了 1 个文件，还有 1 步',
    '跑了 1 条命令',
    '跑了 1 条命令 · 用了 1 分钟'
  ])

  // R11 样式：12.5px、提示字色、和正文对齐（左缩 20）、上 4 下 12
  const first = steps.first()
  expect(await first.evaluate((el) => getComputedStyle(el).fontSize)).toBe('12.5px')
  expect(await first.evaluate((el) => getComputedStyle(el).color)).toBe(await colorVar(page, '--text3'))
  expect(await first.evaluate((el) => getComputedStyle(el).marginTop)).toBe('-6px')
  expect(await first.evaluate((el) => getComputedStyle(el).marginBottom)).toBe('2px')
  expect(await first.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('20px')
  const offsets = await page.evaluate(() => {
    const s = document.querySelector('.log .steps')!
    const sum = s.querySelector('summary')!
    const say = document.querySelector('.log .say.md')!
    return { padding: sum.getBoundingClientRect().left - s.getBoundingClientRect().left, aligned: sum.getBoundingClientRect().left - say.getBoundingClientRect().left }
  })
  expect(offsets.padding).toBeCloseTo(20, 0)
  expect(offsets.aligned).toBeCloseTo(20, 0)
  const marker = await first.locator('summary').evaluate((el) => getComputedStyle(el, '::before').content)
  expect(marker).toContain('⎿')
  expect(marker).not.toContain('›')

  // R12 点开本段：进度一句 + 4 条步骤（不再有进度就藏真步骤）、最下面看原始记录、悬停有底色、再点收起
  const second = steps.nth(1)
  const summary = second.locator('summary')
  await summary.click()
  await expect(second.locator('li')).toHaveText(['看看改成什么样', '改文件 /项目/a.txt', '读文件 /项目/b.txt', '做了 查了文档', '跑命令 npm run check'])
  await expect(second.getByRole('button', { name: '看原始记录' })).toBeVisible()
  await summary.hover()
  await expect.poll(async () => summary.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await colorVar(page, '--hover'))
  await second.getByRole('button', { name: '看原始记录' }).click()
  const raw = page.getByRole('dialog', { name: '原始记录' })
  await expect(raw).toContainText('npm run check')
  await expect(raw).not.toContainText('npm test')
  await expect(raw).not.toContainText('npm run build')
  await page.keyboard.press('Escape')
  await summary.click()
  expect(await second.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false)

  // R15 前几行都不带「用了」
  const texts = await steps.locator('summary').allTextContents()
  expect(texts.slice(0, 3).every((t) => !t.includes('用了'))).toBe(true)
})

test('R15b 收尾段只有「进度」不出行：总用时仍挂在前面最后一条灰字上，不丢', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(7), 类: '你', 内容: '收个尾' },
    { 序号: 2, 时间: T(7), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(7), 类: '过程', 内容: { 种类: '命令', 标题: 'npm run lint', 结果: '成功', 步骤号: 'a' } },
    { 序号: 4, 时间: T(6), 类: '员工', 内容: '检查做完了。' },
    { 序号: 5, 时间: T(6), 类: '员工', 内容: '就这些。' },
    // 真实顺序：话先记，进度后记；收尾只有这一句进度，不该出灰字行
    { 序号: 6, 时间: T(6), 类: '过程', 内容: { 种类: '进度', 标题: '整理一下结论' } },
    { 序号: 7, 时间: T(6), 类: '标记', 内容: '结束' }
  ])
  const steps = page.locator('.steps')
  await expect(steps).toHaveCount(1)
  await expect(steps.locator('summary')).toHaveText('跑了 1 条命令 · 用了 1 分钟')
  expect(await logText(page)).not.toContain('记了')
})

test('R11b 灰字按上一句话定位：长间隔的时间分隔不被它挪走；同轮答题后灰字仍在答话上面', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(40), 类: '你', 内容: '慢慢做' },
    { 序号: 2, 时间: T(30), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(30), 类: '员工', 内容: '第一段。' },
    { 序号: 4, 时间: T(24), 类: '过程', 内容: { 种类: '命令', 标题: 'npm test', 结果: '成功', 步骤号: 'a' } },
    { 序号: 5, 时间: T(20), 类: '员工', 内容: '第二段。' },
    { 序号: 6, 时间: T(15), 类: '过程', 内容: { 种类: '命令', 标题: 'npm run build', 结果: '成功', 步骤号: 'b' } },
    { 序号: 7, 时间: T(10), 类: '员工', 内容: '第三段。' },
    { 序号: 8, 时间: T(10), 类: '标记', 内容: '结束' }
  ])
  await expect(page.locator('.steps')).toHaveCount(2)
  const seq = await page.locator('.log-in > *').evaluateAll((els) =>
    els
      .map((e) =>
        e.classList.contains('time')
          ? 'time'
          : e.classList.contains('who')
            ? 'who'
            : e.classList.contains('steps')
              ? 'steps'
              : e.matches('.say.md')
                ? 'say'
                : e.classList.contains('me')
                  ? 'me'
                  : ''
      )
      .filter(Boolean)
  )
  // 灰字挂在上一条话后面；原来该有的时间分隔还在（两次 10 分钟的间隔）
  expect(seq).toEqual(['time', 'me', 'time', 'who', 'say', 'steps', 'time', 'who', 'say', 'steps', 'time', 'who', 'say'])
})

test('R11c 员工边干边问、我答过以后：本段的灰字仍在我说的话上面', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(8), 类: '你', 内容: '先问再干' },
    { 序号: 2, 时间: T(8), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(7), 类: '员工', 内容: '用哪种颜色？', 选择: [{ 标题: '颜色', 选项: ['白色', '红色'] }] },
    { 序号: 4, 时间: T(7), 类: '你', 内容: '白色' },
    { 序号: 5, 时间: T(7), 类: '标记', 内容: '答了题 #3' },
    { 序号: 6, 时间: T(6), 类: '过程', 内容: { 种类: '命令', 标题: 'npm run paint', 结果: '成功', 步骤号: 'a' } },
    { 序号: 7, 时间: T(6), 类: '员工', 内容: '刷好了。' },
    { 序号: 8, 时间: T(6), 类: '标记', 内容: '结束' }
  ])
  await expect(page.locator('.steps')).toHaveCount(1)
  const seq = await page.locator('.log-in > *').evaluateAll((els) =>
    els
      .map((e) => (e.classList.contains('who') ? 'who' : e.classList.contains('steps') ? 'steps' : e.matches('.say.md') ? 'say' : e.classList.contains('me') ? 'me' : ''))
      .filter(Boolean)
  )
  expect(seq).toEqual(['me', 'who', 'say', 'steps', 'me', 'who', 'say'])
})

test('R11d 上一轮缺「结束」：下一轮「开始」封住它，旧的步骤不会算进下一轮，也不会丢', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(20), 类: '你', 内容: '跑一下' },
    { 序号: 2, 时间: T(20), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(19), 类: '过程', 内容: { 种类: '命令', 标题: 'npm test', 结果: '成功', 步骤号: 'a' } },
    // 收尾的「结束」没写进来：下一轮照常开始
    { 序号: 4, 时间: T(10), 类: '标记', 内容: '开始' },
    { 序号: 5, 时间: T(9), 类: '过程', 内容: { 种类: '命令', 标题: 'npm run build', 结果: '成功', 步骤号: 'b' } },
    { 序号: 6, 时间: T(9), 类: '标记', 内容: '结束' }
  ])
  const steps = page.locator('.steps')
  await expect(steps).toHaveCount(2)
  await expect(steps.locator('summary')).toHaveText(['跑了 1 条命令', '跑了 1 条命令 · 用了 1 分钟'])
  await steps.first().locator('summary').click()
  await steps.first().getByRole('button', { name: '看原始记录' }).click()
  const raw = page.getByRole('dialog', { name: '原始记录' })
  await expect(raw).toContainText('npm test')
  await expect(raw).not.toContainText('npm run build')
})

test('R11e 往上翻加载更早记录：展开的步骤不会跑到别的轮次上', async () => {
  const lines: unknown[] = []
  let n = 0
  for (let i = 0; i < 100; i++) {
    const t = T(1000 - i)
    lines.push({ 序号: ++n, 时间: t, 类: '你', 内容: `第 ${i} 轮` })
    lines.push({ 序号: ++n, 时间: t, 类: '标记', 内容: '开始' })
    lines.push({ 序号: ++n, 时间: t, 类: '过程', 内容: { 种类: '命令', 标题: `npm run check-${i}`, 结果: '成功', 步骤号: `s${i}` } })
    lines.push({ 序号: ++n, 时间: t, 类: '员工', 内容: `第 ${i} 轮做完了。` })
    lines.push({ 序号: ++n, 时间: t, 类: '标记', 内容: '结束' })
  }
  const { page } = await setup(lines)
  const steps = page.locator('.steps')
  await expect(steps).toHaveCount(40)
  // 首屏是第 60～99 轮，中间一格是第 80 轮：展开它
  await expect(steps.nth(20)).toContainText('跑命令 npm run check-80')
  await steps.nth(20).locator('summary').click()
  const openItem = async () => {
    const open = page.locator('.steps[open]')
    await expect(open).toHaveCount(1)
    return open.locator('li').allTextContents()
  }
  expect(await openItem()).toContain('跑命令 npm run check-80')
  // 还没往上翻：第 20 轮不在页面上
  await expect(steps.filter({ hasText: 'check-20' })).toHaveCount(0)
  // 滚到顶端：加载更早的一页，等第 20 轮出现
  await page.locator('.log').evaluate((el) => { el.scrollTop = 0 })
  await expect(steps).toHaveCount(80)
  await expect(steps.filter({ hasText: 'check-20' })).toHaveCount(1)
  // 仍然只有第 80 轮的步骤展开，内容仍是 check-80
  expect(await openItem()).toContain('跑命令 npm run check-80')
})

test('R11f 第一段灰字的时间分隔按这一段第一步算，不挪到最后一句前面', async () => {
  const { page } = await setup([
    { 序号: 1, 时间: T(30), 类: '你', 内容: '先跑再回我' },
    { 序号: 2, 时间: T(30), 类: '标记', 内容: '开始' },
    { 序号: 3, 时间: T(18), 类: '过程', 内容: { 种类: '命令', 标题: 'npm test', 结果: '成功', 步骤号: 'a' } },
    { 序号: 4, 时间: T(11), 类: '员工', 内容: '测试和构建都跑完了。' },
    { 序号: 5, 时间: T(10), 类: '标记', 内容: '结束' }
  ])
  await expect(page.locator('.steps')).toHaveCount(1)
  const seq = await page.locator('.log-in > *').evaluateAll((els) =>
    els
      .map((e) => (e.classList.contains('time') ? 'time' : e.classList.contains('who') ? 'who' : e.classList.contains('steps') ? 'steps' : e.matches('.say.md') ? 'say' : e.classList.contains('me') ? 'me' : ''))
      .filter(Boolean)
  )
  // 12 分钟的时间分隔在灰字前，7 分钟的间隔不再多出一条；灰字在上，最后的回复在下
  expect(seq).toEqual(['time', 'me', 'time', 'who', 'steps', 'say'])
  await expect(page.locator('.steps summary')).toContainText('跑了 1 条命令 · 用了 20 分钟')
})

test('R13 干活中：已经说完的两段之间就出灰字；最后一句后面等跑完才出，正在干那行照旧', async () => {
  const { page } = await setup([], { brain: 'dsh' })
  await page.getByLabel('输入框').fill('分段汇报')
  await page.getByLabel('输入框').press('Enter')

  const says = page.locator('.log .say')
  // 下一句还在流式显示（没归档）时，前面已经做完的步骤就该有摘要
  await expect(page.locator('.log .say.live')).toContainText('第一处看完了。', { timeout: 15000 })
  await expect(page.locator('.steps')).toHaveCount(1)
  await expect(says.filter({ hasText: '第二处也看完了，还剩最后一处。' })).toBeVisible({ timeout: 15000 })
  // 第三步真的开跑，第三句才算封口：这时候数灰字行才是稳定的
  await expect(page.locator('.typing')).toContainText('第 3 步')
  await expect(page.locator('.log .say.md')).toHaveCount(3)
  await expect(page.locator('.steps')).toHaveCount(2)
  const summaries = await page.locator('.steps summary').allTextContents()
  expect(summaries.every((t) => !t.includes('用了'))).toBe(true)
  await expect(page.locator('.typing')).toBeVisible()

  await expect(says.filter({ hasText: '都看完了。' })).toBeVisible({ timeout: 15000 })
  await expect(page.locator('.typing')).toHaveCount(0)
  await expect(page.locator('.steps')).toHaveCount(3)
  const done = await page.locator('.steps summary').allTextContents()
  expect(done[2]).toContain('· 用了')
  expect(done.slice(0, 2).every((t) => !t.includes('用了'))).toBe(true)
})

test('R13b 两步之间只流出一句「进度：」时，灰字不提前冒出又消失', async () => {
  const { page } = await setup([], { brain: 'dsh' })
  await page.getByLabel('输入框').fill('进度夹两步')
  await page.getByLabel('输入框').press('Enter')
  await expect(page.locator('.log .say.live')).toContainText('第一步跑完了', { timeout: 15000 })
  await expect(page.locator('.steps')).toHaveCount(0)
  await expect(page.locator('.log .say').filter({ hasText: '两步都跑完了。' })).toBeVisible({ timeout: 15000 })
  await expect(page.locator('.steps')).toHaveCount(1)
  await expect(page.locator('.steps summary')).toContainText('跑了 2 条命令 · 用了')
})

test('R16 深色：圆点、灰字跟深色变量；文件卡和我说的话照旧', async () => {
  const file = path.join(tmp('dark'), '说明.md')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '# 深色文件卡\n\n正文\n')
  const { page } = await setup(
    [
      { 序号: 1, 时间: T(5), 类: '你', 内容: '深色看看' },
      { 序号: 2, 时间: T(5), 类: '标记', 内容: '开始' },
      { 序号: 3, 时间: T(5), 类: '过程', 内容: { 种类: '命令', 标题: 'npm test', 结果: '成功', 步骤号: 'a' } },
      { 序号: 4, 时间: T(4), 类: '员工', 内容: `深色里 **重点** 和 [说明.md](${file})。` },
      { 序号: 5, 时间: T(4), 类: '标记', 内容: '结束' }
    ],
    { theme: 'dark' }
  )
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  const say = page.locator('.log .say.md').first()
  const text = await colorVar(page, '--text')
  expect(text).toBe('rgb(233, 232, 228)')
  expect(await say.evaluate((el) => getComputedStyle(el, '::before').backgroundColor)).toBe(text)
  expect(await page.locator('.steps').evaluate((el) => getComputedStyle(el).color)).toBe(await colorVar(page, '--text3'))
  expect(await page.locator('.me').first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await colorVar(page, '--me'))

  await page.locator('.card.deliver').first().getByRole('button', { name: /打开/ }).click()
  const fc = page.getByRole('complementary', { name: '文件卡' }).locator('.fc-body .say.md').first()
  await expect(fc).toBeVisible()
  expect(await fc.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('0px')
  expect(await fc.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none')
  expect(await fc.evaluate((el) => getComputedStyle(el).color)).toBe(text)
})