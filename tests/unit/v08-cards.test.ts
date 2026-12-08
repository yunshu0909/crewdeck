import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as service from '../../src/main/service'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// 0.8 第 3 件：入职记录（U1）、往前取（U2）

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const TEMPLATES = path.join(REPO, 'templates')
const api = service as unknown as Record<string, (...a: unknown[]) => unknown>

describe('0.8 对话里的东西：主进程补的', () => {
  it('U1 入职成功记一笔、重开还在；入职被拦下不记', async () => {
    const { hiredList } = (await import('../../src/main/employees/hired').catch(() => ({ hiredList: () => [] }))) as { hiredList: (p: unknown) => Array<{ id: string; 名字: string }> }
    const place = tempPlace()
    const dir = path.join(place.root, '总管的桌面', '草稿', '笔记员')
    fs.cpSync(path.join(TEMPLATES, '空白员工'), dir, { recursive: true })
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
    fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '笔记员', 头衔: '整理笔记', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面' }))
    fs.writeFileSync(path.join(dir, '我是谁.md'), '我是笔记员，整理笔记。')
    const d = service.listDrafts(place, path.join(TEMPLATES, '空白员工'))[0]!
    expect(() => service.hire(place, '笔记员', 'wrong', path.join(TEMPLATES, '空白员工'))).toThrow()
    expect(hiredList(place)).toHaveLength(0)
    service.hire(place, '笔记员', d.凭据, path.join(TEMPLATES, '空白员工'))
    expect(hiredList(place)).toMatchObject([{ id: '笔记员', 名字: '笔记员' }])
  })

  it('U2 往前取：450 条先给最后 200 条、标着还有更早；往前两次取完，序号接得上', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲' }))
    // 直接写好 450 行（一条条追加要每次重读整份，拖慢同时跑的别的测试）
    const t = new Date().toISOString()
    fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), Array.from({ length: 450 }, (_, i) => JSON.stringify({ 序号: i + 1, 时间: t, 类: '你', 内容: `第${i + 1}句` })).join('\n') + '\n')
    const d = service.detail(place, '甲') as ReturnType<typeof service.detail> & { 还有更早?: boolean }
    expect(d.对话).toHaveLength(200)
    expect(d.对话[0]!.序号).toBe(251)
    expect(d.还有更早).toBe(true)
    const a = api.older!(place, '甲', 251) as { 对话: Array<{ 序号: number }>; 还有更早: boolean }
    expect(a.对话.map((e) => e.序号)).toEqual(Array.from({ length: 200 }, (_, i) => 51 + i))
    expect(a.还有更早).toBe(true)
    const b = api.older!(place, '甲', 51) as { 对话: Array<{ 序号: number }>; 还有更早: boolean }
    expect(b.对话.map((e) => e.序号)).toEqual(Array.from({ length: 50 }, (_, i) => 1 + i))
    expect(b.还有更早).toBe(false)
  })
})

describe('0.8 对话里的东西：首审后补的', () => {
  it('U3 入职记录里名字、头衔照草稿卡那样打码', async () => {
    const { hiredList } = await import('../../src/main/employees/hired')
    const place = tempPlace()
    const dir = path.join(place.root, '总管的桌面', '草稿', '笔记员')
    fs.cpSync(path.join(TEMPLATES, '空白员工'), dir, { recursive: true })
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
    fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: '笔记员', 头衔: '钥匙 ghp_abcdefghijklmnopqrstuvwxyz0123456789 别外传', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面' }))
    fs.writeFileSync(path.join(dir, '我是谁.md'), '我是笔记员，整理笔记。')
    const d = service.listDrafts(place, path.join(TEMPLATES, '空白员工'))[0]!
    service.hire(place, '笔记员', d.凭据, path.join(TEMPLATES, '空白员工'))
    expect(JSON.stringify(hiredList(place))).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  })

  it('U4 没登录的大脑不留着：登录好了再选中就能用，不用重启', async () => {
    const { Relay } = await import('../../src/main/relay')
    const { CodexBrain } = await import('../../src/main/brains/codex')
    const { acceptGuard } = await import('../../src/main/employees/guard')
    const { FAKE_CODEX, fakeEnv } = await import('./brain-helpers')
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 名字: '甲', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const flag = path.join(place.state, '没登录')
    fs.writeFileSync(flag, '')
    const f = fakeEnv({ FAKE_CODEX_LOGGED_OUT_FILE: flag })
    const relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined)
    try {
      expect((await relay.prepare('甲'))?.登录).toBe('没登录')
      expect(relay.info('甲')).toBeUndefined()
      fs.rmSync(flag)
      expect((await relay.prepare('甲'))?.登录).not.toBe('没登录')
    } finally {
      relay.shutdown()
    }
  })
})

describe('0.8 对话里的东西：复查后补的', () => {
  it('U5 大脑报了具体原因再退出：原因写在最前；只是被打断的照旧是那一句', async () => {
    const { turnOutcome } = await import('../../src/shared/outcome')
    const e = (n: number, 类: string, 内容: unknown) => ({ 序号: n, 时间: '2026-11-29T00:00:00Z', 类: 类 as never, 内容 })
    expect(turnOutcome([e(1, '标记', '开始'), e(2, '标记', '大脑报错：连接被代理拒绝'), e(3, '标记', 'Codex退出了'), e(4, '标记', '被打断')])!.一句).toBe(
      '连接被代理拒绝，Codex退出了，这一轮被打断了，没有自动接着做'
    )
    expect(turnOutcome([e(1, '标记', '开始'), e(2, '标记', '被打断')])!.一句).toBe('这一轮被打断了，没有自动接着做')
  })
})
