import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { expect, test } from '@playwright/test'
import { MAIN, tmp } from './helpers'

// 第 5 条否决：不开任何网络端口。不经 Playwright（它自己会开调试端口），直接起应用查整棵进程树。

const require = createRequire(import.meta.url)
const ELECTRON = require('electron') as unknown as string

function tree(pid: number): number[] {
  const out = [pid]
  for (let i = 0; i < out.length; i++) {
    try {
      const kids = execFileSync('pgrep', ['-P', String(out[i])], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number)
      out.push(...kids)
    } catch {
      // 没有子进程
    }
  }
  return out
}

/** lsof 找不到匹配时退出 1、什么都不打；别的失败（工具没有、没权限）让测试失败，不当成「没有端口」。 */
function listening(pids: number[], proto: string[]): string {
  const r = spawnSync('lsof', ['-nP', '-a', '-p', pids.join(','), ...proto], { encoding: 'utf8' })
  if (r.error) throw new Error(`lsof 跑不起来：${r.error.message}`)
  if (r.status === 0) return r.stdout
  if (r.status === 1 && !r.stdout.trim() && !r.stderr.trim()) return ''
  throw new Error(`lsof 检查失败（退出 ${r.status}）：${r.stderr}`)
}

test('E5b 进程树里没有任何监听端口', async () => {
  const child = spawn(ELECTRON, [MAIN], {
    env: { ...process.env, CREWDECK_TEST: '1', CREWDECK_HOME: tmp('root'), CREWDECK_STATE: tmp('state') },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('等不到就绪')), 30000)
      child.stdout.on('data', (d) => {
        if (String(d).includes('CREWDECK_READY')) {
          clearTimeout(t)
          resolve()
        }
      })
      child.on('exit', (c) => reject(new Error(`提前退出 ${c}`)))
    })
    await new Promise((r) => setTimeout(r, 1500))
    const pids = tree(child.pid!)
    expect(pids.length).toBeGreaterThan(1)
    expect(listening(pids, ['-iTCP', '-sTCP:LISTEN'])).toBe('')
    expect(listening(pids, ['-iUDP'])).toBe('')
  } finally {
    child.kill()
  }
})
