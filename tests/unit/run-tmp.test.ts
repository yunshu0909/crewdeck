import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { killOrphanFakeBrains, sweepTestTmp } from '../run-tmp'

// 测试的临时文件夹不再堆在系统临时目录里：每次跑测试放进自己的一个文件夹，跑完删；开跑前清掉崩掉留下的。

const base = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-base-'))
const deadPid = () => {
  let pid = 999999
  for (;;) {
    try {
      process.kill(pid, 0)
      pid--
    } catch {
      return pid
    }
  }
}
const startedOf = (pid: number) => execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim()
const old = (p: string, hours: number) => {
  const t = (Date.now() - hours * 3600_000) / 1000
  fs.utimesSync(p, t, t)
}

describe('测试临时文件夹清理', () => {
  it('T1 进程已经不在的那次测试，它的文件夹清掉；还在跑的不动', () => {
    const b = base()
    const dead = path.join(b, `crewdeck-run-${deadPid()}-abc`)
    const live = path.join(b, `crewdeck-run-${process.pid}-def`)
    fs.mkdirSync(path.join(dead, 'x'), { recursive: true })
    fs.writeFileSync(path.join(dead, '.crewdeck-test-run'), '1')
    fs.mkdirSync(live)
    sweepTestTmp(b)
    expect(fs.existsSync(dead)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
  })

  it('T2 以前散落的 crewdeck-* 临时文件夹：放了 6 小时以上的清掉，新的不动；别的项目的不碰', () => {
    const b = base()
    const stale = path.join(b, 'crewdeck-e2e-root-aaa')
    const fresh = path.join(b, 'crewdeck-e2e-root-bbb')
    const other = path.join(b, 'someone-else-ccc')
    for (const d of [stale, fresh, other]) fs.mkdirSync(d)
    old(stale, 7)
    old(other, 7)
    sweepTestTmp(b)
    expect(fs.existsSync(stale)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
    expect(fs.existsSync(other)).toBe(true)
  })

  it('T4 假大脑的记号：中断那一次留下的收掉；还在跑的那次不碰；老式的临时文件夹删了也找得到', async () => {
    const b = base()
    const root = path.join(b, '.crewdeck-test-brains')
    const dead = path.join(root, 'crewdeck-run-999999-abc')
    const live = path.join(root, `crewdeck-run-${process.pid}-run`)
    fs.mkdirSync(dead, { recursive: true })
    fs.mkdirSync(live, { recursive: true })
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    const keep = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    try {
      fs.writeFileSync(path.join(dead, String(child.pid)), startedOf(child.pid!))
      fs.writeFileSync(path.join(live, String(keep.pid)), startedOf(keep.pid!))
      killOrphanFakeBrains(b)
      for (let i = 0; i < 100; i++) {
        try { process.kill(child.pid!, 0) } catch { break }
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(() => process.kill(child.pid!, 0)).toThrow()
      expect(fs.existsSync(path.join(dead, String(child.pid)))).toBe(false)
      expect(() => process.kill(keep.pid!, 0)).not.toThrow()
      expect(fs.existsSync(path.join(live, String(keep.pid)))).toBe(true)
    } finally {
      for (const p of [child.pid, keep.pid]) {
        if (!p) continue
        try { process.kill(p, 'SIGKILL') } catch { /* 已经没了 */ }
      }
    }
  })

  it('T5 记号里的进程号被系统分给别的程序（启动时间对不上）：不杀', async () => {
    const b = base()
    const dir = path.join(b, '.crewdeck-test-brains', 'crewdeck-run-999999-reuse')
    fs.mkdirSync(dir, { recursive: true })
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    try {
      fs.writeFileSync(path.join(dir, String(child.pid)), '这是另一个程序的启动时间')
      killOrphanFakeBrains(b)
      expect(() => process.kill(child.pid!, 0)).not.toThrow()
      expect(fs.existsSync(path.join(dir, String(child.pid)))).toBe(false)
    } finally {
      try { process.kill(child.pid!, 'SIGKILL') } catch { /* 已经没了 */ }
    }
  })

  it('T6 兜底扫的时候：另一轮还在跑的测试留了记号的假大脑不碰，没人认的才收', async () => {
    const b = base()
    const root = path.join(b, '.crewdeck-test-brains')
    const live = path.join(root, `crewdeck-run-${process.pid}-other`)
    fs.mkdirSync(live, { recursive: true })
    // 父进程马上退出，假大脑就归系统收养（PPID=1），跟另一轮测试里脱离出去的一模一样
    const orphan = () => new Promise<number>((resolve) => {
      const script = `const c = require('node:child_process').spawn('node', [${JSON.stringify(path.resolve('tests/fakes/fake-codex.mjs'))}, 'app-server'], { detached: true, stdio: 'ignore', env: { ...process.env, FAKE_CODEX_IGNORE_TERM: '1' } }); console.log(c.pid); c.unref(); process.exit(0)`
      const p = spawn('node', ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
      p.stdout.once('data', (d) => resolve(Number(String(d).trim())))
    })
    const parent = (pid: number) => execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    const kept = await orphan()
    fs.writeFileSync(path.join(live, String(kept)), startedOf(kept))
    for (let i = 0; i < 100 && parent(kept) !== '1'; i++) await new Promise((r) => setTimeout(r, 20))
    try {
      killOrphanFakeBrains(b)
      await new Promise((r) => setTimeout(r, 200))
      expect(() => process.kill(kept, 0)).not.toThrow()
    } finally {
      try { process.kill(kept, 'SIGKILL') } catch { /* 已经没了 */ }
    }
  })

  it('T3 不是测试留下的不碰：没有记号的 run 文件夹、别的 crewdeck-* 名字、同名的普通文件', () => {
    const b = base()
    const unmarked = path.join(b, `crewdeck-run-${deadPid()}-zzz`)
    const notTest = path.join(b, 'crewdeck-notes-keep')
    const file = path.join(b, 'crewdeck-e2e-root-file')
    fs.mkdirSync(unmarked)
    fs.mkdirSync(notTest)
    fs.writeFileSync(file, 'x')
    for (const p of [unmarked, notTest, file]) old(p, 7)
    sweepTestTmp(b)
    for (const p of [unmarked, notTest, file]) expect(fs.existsSync(p)).toBe(true)
  })
})
