import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { currentBrain, setCurrentBrain } from '../../src/main/brains/current'
import { loadSession } from '../../src/main/brains/sessions'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard, checkGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import * as service from '../../src/main/service'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, tempRoot, writeEmployee } from './helpers'

// 0.8.2 第 2 件：删除员工。只在临时目录里删；「废纸篓」是测试自己传进去的一个临时文件夹。

const TEMPLATES = fileURLToPath(new URL('../../templates', import.meta.url))
let relay: Relay | undefined
afterEach(() => relay?.shutdown())

function setup(opts: { trash?: (dir: string) => Promise<void> } = {}) {
  const place = tempPlace()
  const f = fakeEnv()
  const trashDir = tempRoot()
  const dirs: Record<string, string> = {}
  for (const n of ['甲', '乙']) {
    dirs[n] = writeEmployee(place.root, n, goodConfig({ 名字: `${n}员工`, 工作目录: '{根}/项目', 能换成: ['dsh'] }), `我是${n}`)
    acceptGuard(place, n)
  }
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  const trash = opts.trash ?? (async (dir: string) => fs.renameSync(dir, path.join(trashDir, path.basename(dir))))
  relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, { trash })
  return { place, f, dirs, trashDir }
}
const talk = async (id: string, text = '你好') => {
  const before = readLog(service.assertUsable(setupPlace!, id).dir).entries.filter((e) => e.类 === '标记' && e.内容 === '结束').length
  await relay!.send(id, text)
  await until(() => readLog(service.assertUsable(setupPlace!, id).dir).entries.filter((e) => e.类 === '标记' && e.内容 === '结束').length > before)
}
let setupPlace: { root: string; state: string } | undefined

function ready() {
  const s = setup()
  setupPlace = s.place
  service.list(s.place) // 记下头像外形、顺序
  return s
}

describe('删除员工', () => {
  it('D1 删除：文件夹进了废纸篓、名册里没了、大脑进程退出、Crewdeck 记的状态都清了；别的员工不受影响', async () => {
    const { place, dirs, trashDir } = ready()
    await talk('甲')
    await talk('乙')
    setCurrentBrain(place.state, dirs['甲']!, 'dsh')
    const real = fs.realpathSync(dirs['甲']!)
    const pid = (relay as unknown as { rt: Map<string, { brain?: { pid?: number } }> }).rt.get('甲')!.brain!.pid!
    expect(loadSession(place.state, dirs['甲']!)).toBeDefined()
    await relay!.remove('甲')
    expect(fs.existsSync(dirs['甲']!)).toBe(false)
    expect(fs.existsSync(path.join(trashDir, '甲', '员工.json'))).toBe(true)
    expect(fs.existsSync(path.join(trashDir, '甲', '对话'))).toBe(true) // 对话、记忆跟着文件夹一起走
    expect(service.list(place).map((s) => s.id)).toEqual(['乙'])
    expect(loadSession(place.state, real)).toBeUndefined()
    expect(currentBrain(place.state, real, goodConfig({ 能换成: ['dsh'] }) as never)).toBe('codex')
    expect(() => process.kill(pid, 0)).toThrow() // 大脑进程退出了
    // 过目记录清了：同样的文件放回去是「新来的」
    fs.renameSync(path.join(trashDir, '甲'), dirs['甲']!)
    expect(checkGuard(place, '甲').状态).toBe('新来的')
    // 乙不受影响
    expect(loadSession(place.state, dirs['乙']!)).toBeDefined()
    expect(checkGuard(place, '乙').状态).toBe('一致')
  })

  it('D2 它在干活：拦下，什么都不动；等你确认时也拦', async () => {
    const { dirs, trashDir } = ready()
    await relay!.send('甲', '慢慢来慢')
    await until(() => relay!.status('甲') === '在干活')
    await expect(relay!.remove('甲')).rejects.toThrow(/干活/)
    expect(fs.existsSync(dirs['甲']!)).toBe(true)
    expect(fs.readdirSync(trashDir)).toEqual([])
    await relay!.stop('甲')
    await until(() => relay!.status('甲') === '空闲')
    await relay!.send('甲', '越界')
    await until(() => relay!.status('甲') === '等你确认')
    await expect(relay!.remove('甲')).rejects.toThrow(/干活|确认/)
    expect(fs.existsSync(dirs['甲']!)).toBe(true)
  })

  it('D3 挪不进废纸篓：不删、说清为什么、状态原样；之后照常说话（接回原来的会话）', async () => {
    const place = tempPlace()
    setupPlace = place
    const f = fakeEnv()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, {
      trash: async () => {
        throw new Error('权限不够，挪不动')
      }
    })
    await talk('甲')
    const session = loadSession(place.state, dir)!.会话
    await expect(relay.remove('甲')).rejects.toThrow(/权限不够/)
    expect(fs.existsSync(path.join(dir, '员工.json'))).toBe(true)
    expect(loadSession(place.state, dir)!.会话).toBe(session)
    expect(checkGuard(place, '甲').状态).toBe('一致')
    await talk('甲', '还在吗')
    const last = readLog(dir).entries.filter((e) => e.类 === '员工').at(-1)!
    expect(last.内容).toBe('收到：还在吗')
    expect(f.read().some((l) => l.类 === '接会话')).toBe(true)
  })

  it('D4 删除过程中：这位员工发话被拒；同名新招的员工另开会话、头像外形重新分', async () => {
    let release!: () => void
    const place = tempPlace()
    setupPlace = place
    const f = fakeEnv()
    const trashDir = tempRoot()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const gate = new Promise<void>((r) => (release = r))
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, {
      trash: async (d) => {
        await gate
        fs.renameSync(d, path.join(trashDir, path.basename(d)))
      }
    })
    service.list(place)
    await talk('甲')
    const p = relay.remove('甲')
    await expect(relay.send('甲', '删到一半说话')).rejects.toThrow(/删除/)
    release()
    await p
    // 同名新招
    const again = writeEmployee(place.root, '甲', goodConfig({ 名字: '新甲', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    expect(loadSession(place.state, again)).toBeUndefined()
    await talk('甲', '我是新来的')
    expect(f.read().filter((l) => l.类 === '接会话')).toHaveLength(0)
    expect(readLog(again).entries.filter((e) => e.类 === '你')).toHaveLength(1) // 不带旧对话
    void dir
  })

  it('D5 总管不能删', () => {
    const place = tempPlace()
    service.ensureChief(place, TEMPLATES)
    expect(() => service.assertRemovable(place, '总管')).toThrow(/总管/)
    writeEmployee(place.root, '甲', goodConfig())
    expect(() => service.assertRemovable(place, '甲')).not.toThrow()
  })

  it('D6 Crewdeck 的状态目录放在它的文件夹里：不删（会把别人的状态一起带走），什么都不动', async () => {
    const place = tempPlace()
    setupPlace = place
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    const state = path.join(dir, '状态')
    fs.mkdirSync(state)
    const trashDir = tempRoot()
    relay = new Relay({ root: place.root, state }, () => new CodexBrain(FAKE_CODEX, fakeEnv().env), () => undefined, { trash: async (d) => fs.renameSync(d, path.join(trashDir, 'x')) })
    await expect(relay.remove('甲')).rejects.toThrow(/状态目录/)
    expect(fs.existsSync(dir)).toBe(true)
  })

  it('D7 删除中不能换大脑；同名入职也要等删完', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const place = tempPlace()
    setupPlace = place
    const f = fakeEnv()
    const trashDir = tempRoot()
    writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目', 能换成: ['dsh'] }))
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, {
      trash: async (d) => {
        await gate
        fs.renameSync(d, path.join(trashDir, 'x'))
      }
    })
    const p = relay.remove('甲')
    await until(() => (relay as unknown as { rt: Map<string, { removing?: boolean }> }).rt.get('甲')?.removing === true)
    await expect(relay.switchBrain('甲', 'dsh')).rejects.toThrow(/删除/)
    expect(() => relay!.forget('甲')).toThrow(/删/)
    expect(await relay.prepare('甲')).toBeUndefined()
    release()
    await p
  })

  it('D8 以前放掉了引用、还没退出的大脑进程（比如停下超时）：删除前要等它退出，再删', async () => {
    const place = tempPlace()
    setupPlace = place
    const trashDir = tempRoot()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    const child = spawn('sleep', ['120'], { stdio: 'ignore' })
    const lstart = execFileSync('ps', ['-p', String(child.pid), '-o', 'lstart='], { encoding: 'utf8' }).trim()
    fs.mkdirSync(place.state, { recursive: true })
    fs.writeFileSync(path.join(place.state, '大脑进程.json'), JSON.stringify({ 甲: { pid: child.pid, 启动: lstart, 脑: 'codex' } }))
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, fakeEnv().env), () => undefined, { trash: async (d) => fs.renameSync(d, path.join(trashDir, 'x')) })
    await relay.remove('甲')
    await until(() => {
      try {
        process.kill(child.pid!, 0)
        return false
      } catch {
        return true
      }
    })
    expect(fs.existsSync(dir)).toBe(false)
  })

  it('D9 换脑放掉过的旧大脑进程记着：删除时一并叫它退出再等；进程号被别的程序占了（启动时间对不上）的不碰', async () => {
    const { dirs, trashDir } = ready()
    const old = spawn('sleep', ['120'], { stdio: 'ignore' })
    const other = spawn('sleep', ['121'], { stdio: 'ignore' })
    const lstart = (p: number) => execFileSync('ps', ['-p', String(p), '-o', 'lstart='], { encoding: 'utf8' }).trim()
    const spawned = (relay as unknown as { spawned: Map<string, Map<number, string>> }).spawned
    spawned.set('甲', new Map([[old.pid!, lstart(old.pid!)], [other.pid!, '1970 年 1 月 1 日']]))
    await relay!.remove('甲')
    await until(() => {
      try {
        process.kill(old.pid!, 0)
        return false
      } catch {
        return true
      }
    })
    process.kill(other.pid!, 0) // 对不上的那个没被碰
    other.kill()
    expect(fs.existsSync(path.join(trashDir, '甲'))).toBe(true)
    void dirs
  })
})
