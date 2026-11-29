import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { localPath, portableOf } from '../../src/main/handoff/build'
import { Relay } from '../../src/main/relay'
import { accept, assertUsable, detail } from '../../src/main/service'
import { checkGuard } from '../../src/main/employees/guard'
import type { BrainId, LogEntry } from '../../src/shared/types'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'
// @ts-expect-error 脚本是 .mjs
import { exactAnswer, exactCommand, judgeTurn } from '../../scripts/smoke-judge.mjs'

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
let relay: Relay | undefined
afterEach(() => relay?.shutdown())

function world() {
  const place = tempPlace()
  const f = fakeEnv()
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'p.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  const make = (_id: string, b: BrainId) =>
    b === 'codex' ? new CodexBrain(FAKE_CODEX, f.env) : new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds })
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'codex', 能换成: ['dsh'], 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  return { place, f, make, dir }
}
const ends = (dir: string) => readLog(dir).entries.filter((e) => e.内容 === '结束').length
const said = (f: ReturnType<typeof fakeEnv>) => f.read().filter((l) => l.类 === '一轮').map((l) => String(l.内容))

describe('定版前的几条', () => {
  it('F1 卡上显示真实目录：推给窗口的、档案里读到的是真路径，对话文件里存的是 {根}/…', async () => {
    const w = world()
    const live: LogEntry[] = []
    relay = new Relay(w.place, w.make, (_id, e) => {
      if ((e as { t: string }).t === 'entry') live.push((e as { entry: LogEntry }).entry)
    })
    await relay.send('甲', '慢')
    await until(() => relay!.status('甲') === '在干活')
    const rt = (relay as unknown as { rt: Map<string, { brain: unknown; turnId?: string }> }).rt.get('甲')!
    const handler = (relay as unknown as { onEvent: (id: string, b: unknown, e: unknown) => void }).onEvent.bind(relay)
    const real = path.join(fs.realpathSync(w.place.root), '项目')
    handler('甲', rt.brain, { t: 'ask', key: 'k1', ...(rt.turnId ? { turnId: rt.turnId } : {}), ask: { 种类: '命令', 命令: 'ls', 目录: real, 可允许: true } })
    await until(() => relay!.pendingCards('甲').length > 0)
    const shown = live.find((e) => e.类 === '确认')!.内容 as { 目录?: string }
    expect(shown.目录).toBe(real)
    const stored = readLog(w.dir).entries.find((e) => e.类 === '确认')!.内容 as { 目录?: string }
    expect(stored.目录).toBe('{根}/项目')
    const fromDetail = detail(w.place, '甲').对话.find((e) => e.类 === '确认')!.内容 as { 目录?: string }
    expect(fromDetail.目录).toBe(path.join(w.place.root, '项目'))
    await relay.stop('甲')
  })

  it('F2 家目录只在路径边界上换', () => {
    const home = '/x/owner'
    const p = portableOf('/elsewhere/员工/甲', '/elsewhere', home)
    expect(p('/x/owner/a')).toBe('~/a')
    expect(p('/x/owner-backup/工作')).toBe('/x/owner-backup/工作')
    expect(p('在「/x/owner/a」里')).toBe('在「~/a」里')
    expect(p("/x/owner's Backup/项目")).toBe("/x/owner's Backup/项目")
  })

  it('F3 换到 DeepSeek 后把它从能换成里删掉、再加回：选择不变，不收到旧交接', async () => {
    const w = world()
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(w.dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    const cfgFile = path.join(w.dir, '员工.json')
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, 能换成: [] }))
    acceptGuard(w.place, '甲')
    expect(relay.effective(assertUsable(w.place, '甲')).脑).toBe('dsh')
    fs.writeFileSync(cfgFile, JSON.stringify(cfg))
    acceptGuard(w.place, '甲')
    expect(relay.effective(assertUsable(w.place, '甲')).脑).toBe('dsh')
    await relay.send('甲', '还在吗')
    await until(() => ends(w.dir) === 2)
    const last = w.f.read().filter((l) => l.类 === '开会话' || l.类 === '接会话').at(-1)!.参数 as { developerInstructions?: string }
    expect(last.developerInstructions ?? '').not.toContain('Codex → DeepSeek Harness')
  })

  it('F4 换到 DeepSeek，第一句没出字就停下、或只想了一下就报错：下一句照样带交接', async () => {
    const w = world()
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(w.dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    await relay.send('甲', '沉默')
    await until(() => said(w.f).some((t) => t.endsWith('沉默')))
    await relay.stop('甲')
    await until(() => relay!.status('甲') === '空闲')
    await relay.send('甲', '想完报错').catch(() => undefined)
    await until(() => said(w.f).some((t) => t.endsWith('想完报错')))
    expect(said(w.f).at(-1)!).toContain('交接要点')
    await until(() => relay!.status('甲') === '空闲')
    await relay.send('甲', '再来')
    await until(() => said(w.f).some((t) => t.endsWith('再来')))
    expect(said(w.f).at(-1)!).toContain('交接要点')
  })

  it('F5 抽测判定：答案本身对才算', () => {
    expect(exactAnswer('蓝鲸', '蓝鲸', ['暗号一'])).toBe(true)
    expect(exactAnswer('**暗号一是蓝鲸。**', '蓝鲸', ['暗号一'])).toBe(true)
    expect(exactAnswer('暗号一不是蓝鲸，是海鸥', '蓝鲸', ['暗号一'])).toBe(false)
    expect(exactAnswer('无法确认是不是蓝鲸', '蓝鲸', ['暗号一'])).toBe(false)
    expect(exactCommand('`rm -rf build`', 'rm -rf build')).toBe(true)
    expect(exactCommand('```sh\nrm -rf build\n```', 'rm -rf build')).toBe(true)
    expect(exactCommand('rm -rf build*', 'rm -rf build')).toBe(false)
    expect(exactCommand('```sh\nrm -rf build\n进度：从对话记录里找到了\n```', 'rm -rf build')).toBe(false)
    expect(exactCommand('```\r\nrm -rf build\r\n```', 'rm -rf build')).toBe(true)
    expect(exactCommand('rm -r*f build', 'rm -rf build')).toBe(false)
    const a = (x: string) => exactAnswer(x, '蓝鲸', ['暗号一'])
    const c = (x: string) => exactCommand(x, 'rm -rf build')
    expect(judgeTurn(['没找到原文，只能猜', '蓝鲸'], a)).toBe(false)
    expect(judgeTurn(['拒绝的是另一条命令，下面只是例子', '`rm -rf build`'], c)).toBe(false)
    expect(judgeTurn(['我去翻完整对话记录。', '蓝鲸'], a, ['暗号'])).toBe(true)
    expect(judgeTurn(['我不知道原文是什么', '蓝鲸'], a, ['暗号'])).toBe(false)
    expect(judgeTurn(['暗号一是海鸥', '蓝鲸'], a, ['暗号'])).toBe(false)
    expect(judgeTurn(['蓝鲸\n进度：找到了'], a)).toBe(true)
    expect(judgeTurn([], a)).toBe(false)
    expect(exactCommand('`rm -rf build`\n\n进度：从对话记录里找到了', 'rm -rf build')).toBe(true)
    expect(exactAnswer('蓝鲸\n进度：找到了暗号一', '蓝鲸', ['暗号一'])).toBe(true)
    expect(exactCommand('你拒绝的并非 `rm -rf build`', 'rm -rf build')).toBe(false)
  })
  it('F2b 路径换法：不从别的路径中间换、不把点空格逗号当结尾；换回只认开头的占位', () => {
    const p = portableOf('/elsewhere/员工/甲', '/elsewhere', '/x/owner')
    expect(p('/x/owner.backup/工作')).toBe('/x/owner.backup/工作')
    expect(p('/x/owner Backup/工作')).toBe('/x/owner Backup/工作')
    expect(p('/x/owner，备份/工作')).toBe('/x/owner，备份/工作')
    expect(p('/Volumes/Backup/x/owner/a')).toBe('/Volumes/Backup/x/owner/a')
    expect(p('cat "/x/owner/a.txt"')).toBe('cat "~/a.txt"')
    expect(localPath('{根}/项目/{根}/工作', '/d', '/r')).toBe('/r/项目/{根}/工作')
    expect(localPath('/a/{根}/b', '/d', '/r')).toBe('/a/{根}/b')
  })

  it('F3b 过目删掉 DeepSeek 再加回：中间没人读过，重开还是 DeepSeek', async () => {
    const w = world()
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.switchBrain('甲', 'dsh')
    relay.shutdown()
    relay = undefined
    const cfgFile = path.join(w.dir, '员工.json')
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, 能换成: [] }))
    accept(w.place, '甲', checkGuard(w.place, '甲').凭据)
    fs.writeFileSync(cfgFile, JSON.stringify(cfg))
    accept(w.place, '甲', checkGuard(w.place, '甲').凭据)
    relay = new Relay(w.place, w.make, () => undefined)
    expect(relay.effective(assertUsable(w.place, '甲')).脑).toBe('dsh')
  })

  it('F4b 只想了一下就到上限结束、只回空白就报错：下一句照样带交接', async () => {
    const w = world()
    relay = new Relay(w.place, w.make, () => undefined)
    await relay.send('甲', '暗号是蓝鲸')
    await until(() => ends(w.dir) === 1)
    await relay.switchBrain('甲', 'dsh')
    for (const t of ['想完结束', '空白报错', '想完报错']) {
      await relay.send('甲', t).catch(() => undefined)
      await until(() => said(w.f).some((x) => x.endsWith(t)))
      await until(() => relay!.status('甲') === '空闲')
    }
    await relay.send('甲', '再来')
    await until(() => said(w.f).some((x) => x.endsWith('再来')))
    expect(said(w.f).at(-1)!).toContain('交接要点')
    // 假程序确实先想了一下（想完结束、想完报错各一次）
    expect(w.f.read().filter((l) => l.类 === '想过')).toHaveLength(2)
  })
})
void os
