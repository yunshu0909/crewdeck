import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { appendEntry } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { createDemo, ensureChief, list } from '../../src/main/service'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8 第 1 件：一轮的结果、侧栏顺序、最后一句、头像外形（计划 v08-look 的 L1～L5）

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const TEMPLATES = path.join(REPO, 'templates')

type Sum = ReturnType<typeof list>[number] & {
  外形?: { 色: number; 形: number }
  最后?: { 谁: string; 一句: string }
  结果?: { 结果: string; 一句?: string }
}
const sums = (place: { root: string; state: string }) => list(place) as Sum[]

/** 整个文件夹每个文件的内容指纹（逐字节比前后）。 */
function snapshot(dir: string): string {
  const h = crypto.createHash('sha256')
  for (const f of (fs.readdirSync(dir, { recursive: true }) as string[]).sort()) {
    const p = path.join(dir, f)
    h.update(f)
    if (fs.statSync(p).isFile()) h.update(fs.readFileSync(p))
  }
  return h.digest('hex')
}

function seeded(lines: Array<[string, unknown]>) {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }))
  acceptGuard(place, '甲')
  for (const [k, v] of lines) appendEntry(dir, k as never, v)
  return sums(place).find((s) => s.id === '甲')!
}

describe('0.8 一轮的结果（L1）', () => {
  it('L1 做完了、问了你、出错停住、被打断、你停下了；还在干、没说过话没有结果', () => {
    expect(seeded([['你', '改个字'], ['标记', '开始'], ['员工', '改好了。'], ['标记', '结束']]).结果).toMatchObject({ 结果: '做完了' })
    expect(seeded([['你', '招个人'], ['标记', '开始'], ['员工', '好。它只给你看，不往外发。\n\n对吗？**'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', '整理笔记'], ['标记', '开始'], ['标记', '这一轮没做成：找不到「笔记」文件夹'], ['标记', '结束']]).结果).toMatchObject({
      结果: '出错停住',
      一句: '找不到「笔记」文件夹'
    })
    expect(seeded([['你', '跑测试'], ['标记', '开始'], ['标记', 'Codex退出了'], ['标记', '被打断']]).结果).toMatchObject({ 结果: '出错停住' })
    expect(seeded([['你', '跑测试'], ['标记', '开始'], ['员工', '先说半句（没说完）'], ['标记', '你停下了'], ['标记', '结束']]).结果).toMatchObject({ 结果: '被你停下' })
    expect(seeded([['你', '跑测试'], ['标记', '开始']]).结果).toBeUndefined()
    expect(seeded([]).结果).toBeUndefined()
    // 上一轮问了你，你又说了一句、它做完了：照最后一轮算
    expect(
      seeded([['你', 'a'], ['标记', '开始'], ['员工', '要哪个？'], ['标记', '结束'], ['你', '第一个'], ['标记', '开始'], ['员工', '好了'], ['标记', '结束']]).结果
    ).toMatchObject({ 结果: '做完了' })
  })

  it('L1b 带选择题的回话算问了你，哪怕它后面还补了一句普通回话', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    appendEntry(dir, '你', '选一个')
    appendEntry(dir, '标记', '开始')
    appendEntry(dir, '员工', '船帆选猫还是狗？\n- 猫\n- 狗', undefined, { 选择: [{ 标题: '船帆选猫还是狗？', 选项: ['猫', '狗'] }] } as never)
    appendEntry(dir, '员工', '已通过指定工具发出问题。')
    appendEntry(dir, '标记', '结束')
    expect(sums(place).find((s) => s.id === '甲')!.结果).toMatchObject({ 结果: '问了你' })
  })
})

let relay: Relay | undefined
afterEach(() => relay?.shutdown())

describe('0.8 带话收尾报结果（L2）', () => {
  it('L2 一轮收尾推一条 turn：普通回话做完了、问句问了你、失败出错停住带原因、停下被你停下', async () => {
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const f = fakeEnv()
    const turns: Array<Record<string, unknown>> = []
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), (_who, e) => {
      if ((e as { t: string }).t === 'turn') turns.push(e as unknown as Record<string, unknown>)
    })
    await relay.send('甲', '你好')
    await until(() => turns.length === 1)
    expect(turns[0]).toMatchObject({ 结果: { 结果: '做完了' } })
    await until(() => relay!.status('甲') === '空闲')
    await relay.send('甲', '要什么颜色？')
    await until(() => turns.length === 2)
    expect(turns[1]).toMatchObject({ 结果: { 结果: '问了你' } })
    await until(() => relay!.status('甲') === '空闲')
    await relay.send('甲', '这次出错')
    await until(() => turns.length === 3)
    expect(turns[2]).toMatchObject({ 结果: { 结果: '出错停住', 一句: '找不到「笔记」文件夹' } })
    await until(() => relay!.status('甲') === '空闲')
    await relay.send('甲', '慢慢说')
    await relay.stop('甲')
    await until(() => turns.length === 4)
    expect(turns[3]).toMatchObject({ 结果: { 结果: '被你停下' } })
  })
})

describe('0.8 侧栏：顺序、一句话、头像（L3～L5）', () => {
  it('L3 总管第一；已有员工按文件夹名；后来的排最后（名字排前面也一样）；重开不变', () => {
    const place = tempPlace()
    writeEmployee(place.root, '乙', goodConfig({ 名字: '乙' }))
    writeEmployee(place.root, '丙', goodConfig({ 名字: '丙' }))
    ensureChief(place, TEMPLATES)
    const first = sums(place).map((s) => s.id)
    expect(first[0]).toBe('总管')
    expect(first.slice(1)).toEqual(['丙', '乙'].sort((a, b) => a.localeCompare(b, 'zh')))
    writeEmployee(place.root, '阿甲', goodConfig({ 名字: '阿甲' })) // 文件夹名排最前，但它是后来的
    const second = sums(place).map((s) => s.id)
    expect(second).toEqual([...first, '阿甲'])
    expect(sums(place).map((s) => s.id)).toEqual(second)
  })

  it('L4 一句话：最后是员工说的写它的话（去掉 Markdown 记号）；最后是我说的加「你：」', () => {
    const s1 = seeded([['你', '改个字'], ['标记', '开始'], ['员工', '**做完了。** 看[验收页](/tmp/a.html)。'], ['标记', '结束']])
    expect(s1.最后).toEqual({ 谁: '员工', 一句: '做完了。 看验收页。' })
    const s2 = seeded([['员工', '你好'], ['你', '再把页脚的年份改成今年']])
    expect(s2.最后).toEqual({ 谁: '你', 一句: '你：再把页脚的年份改成今年' })
  })

  it('L5 头像外形：总管没有；三个员工颜色、形状各不相同；再列不变；记在状态里，员工文件夹一个字节不变', () => {
    const place = tempPlace()
    const dirs = ['甲', '乙', '丙'].map((n) => writeEmployee(place.root, n, goodConfig({ 名字: n })))
    ensureChief(place, TEMPLATES)
    const before = dirs.map(snapshot)
    const chiefBefore = snapshot(path.join(place.root, '员工', '总管'))
    const l = sums(place)
    expect(l.find((s) => s.id === '总管')!.外形).toBeUndefined()
    const looks = l.filter((s) => s.id !== '总管').map((s) => s.外形!)
    for (const x of looks) {
      expect(x.色).toBeGreaterThanOrEqual(1)
      expect(x.色).toBeLessThanOrEqual(7)
      expect(x.形).toBeGreaterThanOrEqual(1)
      expect(x.形).toBeLessThanOrEqual(4)
    }
    expect(new Set(looks.map((x) => x.色)).size).toBe(3)
    expect(new Set(looks.map((x) => x.形)).size).toBe(3)
    expect(sums(place).filter((s) => s.id !== '总管').map((s) => s.外形)).toEqual(looks)
    expect(dirs.map(snapshot)).toEqual(before)
    expect(snapshot(path.join(place.root, '员工', '总管'))).toBe(chiefBefore)
    expect(fs.readFileSync(path.join(place.state, '头像.json'), 'utf8')).toContain('"甲"')
  })
})

describe('0.8 审计划后补的（L1b、L3b、L5b、L6）', () => {
  it('L1b 还没发出去就停下也算你停的；问句后面跟选项、跟进度行也认得出；只截到末尾、没有「开始」也照认', () => {
    expect(seeded([['你', 'a'], ['标记', '开始'], ['标记', '你停下了（还没发给大脑）'], ['标记', '结束']]).结果).toMatchObject({ 结果: '被你停下' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '你想要哪种？\n\n1. 白色\n2. 红色'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '先确认一下：要合到本地吗？\n进度：读完了代码'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '改好了。\n\n- 改了标题\n- 跑了测试'], ['标记', '结束']]).结果).toMatchObject({ 结果: '做完了' })
    // 只有末尾一截（「开始」在截之外）：照最后一个「结束」往前认
    expect(seeded([['员工', '还要我做什么吗？'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
  })

  it('L3b 删掉的演练员工重新建：新的排最后、重新分外形；设置有问题的员工不读对话、照样列出', () => {
    const place = tempPlace()
    writeEmployee(place.root, '演练员工', goodConfig({ 名字: '演练员工' }))
    writeEmployee(place.root, '乙', goodConfig({ 名字: '乙' }))
    expect(sums(place).map((s) => s.id)).toEqual(['乙', '演练员工'].sort((a, b) => a.localeCompare(b, 'zh')))
    fs.rmSync(path.join(place.root, '员工', '演练员工'), { recursive: true })
    sums(place)
    createDemo(place, TEMPLATES)
    expect(sums(place).map((s) => s.id)).toEqual(['乙', '演练员工'])
    const bad = writeEmployee(place.root, '坏的', '{ 坏了')
    appendEntry(bad, '员工', '不该被读到')
    const l = sums(place)
    expect(l.find((s) => s.id === '坏的')).toMatchObject({ 问题: [expect.stringContaining('JSON')] })
    expect(l.find((s) => s.id === '坏的')!.最后).toBeUndefined()
  })

  it('L5b 状态目录写不进去：头像用按名字算的固定外形，再列不变；列表照常', () => {
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 名字: '甲' }))
    fs.chmodSync(place.state, 0o500)
    try {
      const a = sums(place)
      const b = sums(place)
      expect(a.map((s) => s.id)).toEqual(['甲'])
      expect(a[0]!.外形).toEqual(b[0]!.外形)
    } finally {
      fs.chmodSync(place.state, 0o700)
    }
  })

  it('L6 应用图标是 1024 × 1024 的方图（总管的脸）', () => {
    const buf = fs.readFileSync(path.join(REPO, 'assets', 'crewdeck-icon.png'))
    expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG')
    expect([buf.readUInt32BE(16), buf.readUInt32BE(20)]).toEqual([1024, 1024])
    expect(fs.readFileSync(path.join(REPO, 'assets', 'crewdeck-icon.svg'), 'utf8')).toContain('#ffd76a')
  })
})

describe('0.8 首审后补的（L1c、L4b、L5c）', () => {
  it('L1c 大脑自己中断（被打断后又记结束）、停不下来被关掉都算出错停住；「0.8 …吗？」、方括号里的问句、问完另发一条进度都认得出', () => {
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '先看看'], ['标记', '被打断'], ['标记', '结束']]).结果).toMatchObject({ 结果: '出错停住' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['标记', '停不下来，关掉了大脑'], ['标记', '被打断']]).结果).toMatchObject({ 结果: '出错停住', 一句: '停不下来，关掉了大脑' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '0.8 现在可以发版了吗？'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '[按原计划继续吗？]'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '要合到本地吗？'], ['员工', '进度：等老板回话'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
  })

  it('L4b 一句话里带括号的链接留文字、行内代码照原文', () => {
    const s = seeded([['员工', '看[验收页](/tmp/a(1).html)，然后打开 `__init__.py`。']])
    expect(s.最后!.一句).toBe('看验收页，然后打开 __init__.py。')
  })

  it('L5c 文件夹名叫 constructor、__proto__ 的员工：照常分外形，名册能整份传给窗口', () => {
    const place = tempPlace()
    for (const n of ['constructor', '__proto__', 'toString']) writeEmployee(place.root, n, goodConfig({ 名字: n }))
    const l = sums(place)
    expect(l.map((s) => s.id).sort()).toEqual(['__proto__', 'constructor', 'toString'])
    for (const s of l) {
      expect(s.外形!.色).toBeGreaterThanOrEqual(1)
      expect(s.外形!.形).toBeGreaterThanOrEqual(1)
    }
    expect(() => structuredClone(l)).not.toThrow()
    expect(sums(place).map((s) => s.外形)).toEqual(l.map((s) => s.外形))
  })
})

describe('0.8 复查后补的（L1d、L3c）', () => {
  it('L1d 全角方括号里的问句、问句后面跟不带空格的编号选项都认得出', () => {
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '［按原计划继续吗？］'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '要哪个方案？\n\n1)原计划\n2)改时间'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
  })

  it('L3c 入职被拦下（名册里已经有同名员工）：已有员工的位置和脸不动', async () => {
    const { hire } = await import('../../src/main/service')
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 名字: '甲' }))
    writeEmployee(place.root, '乙', goodConfig({ 名字: '乙' }))
    const before = sums(place).map((s) => [s.id, s.外形])
    const draft = path.join(place.root, '总管的桌面', '草稿', '甲')
    fs.cpSync(path.join(TEMPLATES, '空白员工'), draft, { recursive: true })
    expect(() => hire(place, '甲', 'whatever', path.join(TEMPLATES, '空白员工'))).toThrow()
    expect(sums(place).map((s) => [s.id, s.外形])).toEqual(before)
  })
})

describe('0.8 体检后补的（L1e）', () => {
  it('L1e 列表项里的问句、问完另起一段写不带空格的字母选项都认得出；全是做完的清单不算', () => {
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '改好了：\n- 标题改了\n- 要我继续改页脚吗？'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '升级还是沿用？\n\nA)沿用\nB)升级'], ['标记', '结束']]).结果).toMatchObject({ 结果: '问了你' })
    expect(seeded([['你', 'a'], ['标记', '开始'], ['员工', '做完了。\n\n- 标题改了\n- 测试过了'], ['标记', '结束']]).结果).toMatchObject({ 结果: '做完了' })
  })
})
