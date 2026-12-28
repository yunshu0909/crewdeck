import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 测试的临时文件夹：每次跑测试（单元或窗口）放进自己的一个「crewdeck-run-<进程号>-…」文件夹，跑完整个删掉；
// 开跑前清掉以前崩掉留下的（那个进程已经不在了），以及老版本散落在系统临时目录里、放了 6 小时以上的 crewdeck-*。
// 以前每条窗口测试留下约 7.6 MB、整套约 1 GB 不删，一天能堆到几十 GB，把硬盘和 macOS 的文件变化记录（fseventsd）都撑爆。

const RUN = 'crewdeck-run-'
const MARK = '.crewdeck-test-run' // 这次测试的文件夹里放一个记号：没有记号的同名文件夹不认、不删
const STALE_MS = 6 * 3600_000
// 老版本测试散落的临时文件夹：只认这些测试自己用过的前缀，而且必须是普通文件夹
const LEGACY = /^crewdeck-(e2e|test|home|fake|current-brain|claude|attach|icon)-/

const startedOf = (pid: number) => {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }
    }).trim()
  } catch {
    return ''
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** 清掉 base 里已经结束的那几次测试的文件夹、和放了 6 小时以上的老式 crewdeck-* 临时文件夹。 */
export function sweepTestTmp(base: string): void {
  let names: string[] = []
  try {
    names = fs.readdirSync(base)
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    const full = path.join(base, name)
    try {
      const st = fs.lstatSync(full)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      if (name.startsWith(RUN)) {
        const pid = Number(name.slice(RUN.length).split('-')[0])
        if (Number.isInteger(pid) && pid > 0 && !alive(pid) && fs.existsSync(path.join(full, MARK))) fs.rmSync(full, { recursive: true, force: true })
      } else if (LEGACY.test(name) && now - st.mtimeMs > STALE_MS) {
        fs.rmSync(full, { recursive: true, force: true })
      }
    } catch {
      // 删不掉的（正被占着、没权限）下次再说
    }
  }
}

/** 窗口测试被强行掐断后留下的 Crewdeck 测试窗口（父进程已经没了）：只认 Playwright 起 Electron 的那条入口，别的不碰。 */
export function killOrphanTestApps(): void {
  let out = ''
  try {
    out = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
  } catch {
    return
  }
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    // 只认 Crewdeck 自己的测试窗口：Playwright 的 Electron 入口 + 某个 crewdeck 目录下构建出的 out/main/index.js
    if (!m || m[2] !== '1' || !m[3]!.includes('playwright-core/lib/server/electron/loader.js') || !/\/crewdeck[^/]*(\/[^/]+)*?\/out\/main\/index\.js/i.test(m[3]!)) continue
    try {
      process.kill(Number(m[1]), 'SIGKILL')
    } catch {
      // 已经没了
    }
  }
}

/**
 * 测试被掐断、应用崩掉后留下的假大脑：每个假程序启动时在测试临时根目录的 `.crewdeck-test-brains/<这次测试>/<进程号>`
 * 留记号，正常退出自己删掉。记号不放在会被删掉的测试文件夹里，中断后下一轮也找得到。
 * 再兜底扫一遍本仓库 `tests/fakes/` 下直接启动、已被系统收养（PPID=1）的假程序，收掉老版本没留记号的。
 */
export function killOrphanFakeBrains(base = process.env.CREWDECK_TMP_BASE ?? os.tmpdir()): void {
  const root = path.join(base, '.crewdeck-test-brains')
  const own = path.basename(process.env.CREWDECK_RUN_TMP ?? '')
  const marked = new Set<number>()
  let runs: string[] = []
  try {
    runs = fs.readdirSync(root)
  } catch {
    runs = []
  }
  for (const run of runs) {
    const dir = path.join(root, run)
    const pid = Number(run.match(/^crewdeck-run-(\d+)-/)?.[1])
    let marks: string[] = []
    try {
      marks = fs.readdirSync(dir)
    } catch {
      continue
    }
    if (run !== own && Number.isInteger(pid) && pid > 0 && alive(pid)) {
      // 另一轮测试还在跑：它的进程不碰，后面兜底扫的时候也要认得，不能当成没主的收掉
      for (const mark of marks) marked.add(Number(mark))
      continue
    }
    for (const mark of marks) {
      const n = Number(mark)
      if (!Number.isInteger(n) || n <= 1) continue
      marked.add(n)
      let started = ''
      try {
        started = fs.readFileSync(path.join(dir, mark), 'utf8').trim()
      } catch {
        // 读不到就只删记号
      }
      // 记号里写着当初的启动时间：号被系统分给别的程序时，启动时间对不上，绝不杀
      if (started && alive(n) && startedOf(n) === started) {
        try {
          process.kill(n, 'SIGKILL')
        } catch {
          // 已经没了
        }
      }
      try {
        fs.rmSync(path.join(dir, mark), { force: true })
      } catch {
        // 删不掉下次再说
      }
    }
    try {
      if (!fs.readdirSync(dir).length) fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 删不掉下次再说
    }
  }
  // 老版本或中断得太早、没留下记号的：只认「node <本仓库>/tests/fakes/fake-*.mjs」这条直接启动命令，
  // 而且父进程已经没了；别的测试还在用的（有记号）也不碰。
  let out = ''
  try {
    out = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' }
    })
  } catch {
    return
  }
  const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/[/\\]+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const direct = new RegExp(`^(?:\\S*\\/)?node\\s+${repo}\\/tests\\/fakes\\/fake-[\\w-]+\\.mjs(?:\\s|$)`)
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    if (!m || m[2] !== '1' || marked.has(Number(m[1]))) continue
    if (!direct.test(m[3]!)) continue
    try {
      process.kill(Number(m[1]), 'SIGKILL')
    } catch {
      // 已经没了
    }
  }
}

/**
 * 这次测试用的临时文件夹：第一次叫时建好，并把 TMPDIR 指过去（之后起的测试进程、Electron 都继承它）；
 * 已经建好（比如 Playwright 的工作进程重读配置）就照用。返回这次的文件夹。
 */
export function claimRunTmp(): string {
  const had = process.env.CREWDECK_RUN_TMP
  if (had && fs.existsSync(had)) return had
  // 监听模式重读配置时，上一轮的文件夹可能已经删了、TMPDIR 还指着它：回到最初的系统临时目录
  const base = process.env.CREWDECK_TMP_BASE ?? os.tmpdir()
  sweepTestTmp(base)
  const dir = fs.mkdtempSync(path.join(base, `${RUN}${process.pid}-`))
  fs.writeFileSync(path.join(dir, MARK), String(process.pid))
  process.env.CREWDECK_RUN_TMP = dir
  process.env.CREWDECK_TMP_BASE = base
  process.env.TMPDIR = dir
  return dir
}

/** 测试跑完：删掉这次的文件夹。 */
export function releaseRunTmp(): void {
  const dir = process.env.CREWDECK_RUN_TMP
  if (dir && path.basename(dir).startsWith(RUN)) fs.rmSync(dir, { recursive: true, force: true })
}
