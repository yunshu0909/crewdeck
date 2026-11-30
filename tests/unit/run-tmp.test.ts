import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { sweepTestTmp } from '../run-tmp'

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
