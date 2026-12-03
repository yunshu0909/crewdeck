import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FAKE_CODEX = fileURLToPath(new URL('../fakes/fake-codex.mjs', import.meta.url))

/** 假大脑的进程记号放在测试临时根目录外面、按「这次测试」分文件夹：临时文件夹删掉也还找得到。 */
const fakeBrainsDir = () => {
  const base = process.env.CREWDECK_TMP_BASE ?? os.tmpdir()
  const run = path.basename(process.env.CREWDECK_RUN_TMP ?? `crewdeck-run-${process.pid}-adhoc`)
  return path.join(base, '.crewdeck-test-brains', run)
}

/** 假 Codex 的日志和标记目录。 */
export function fakeEnv(extra: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-fake-'))
  const log = path.join(dir, 'log.jsonl')
  const mark = path.join(dir, '标记')
  fs.mkdirSync(mark)
  const codexHome = path.join(dir, 'codex-home')
  fs.mkdirSync(codexHome)
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: codexHome, FAKE_LOG: log, FAKE_MARK_DIR: mark, FAKE_BRAIN_PIDS: fakeBrainsDir(), ...extra }
  const read = (): Array<Record<string, unknown>> =>
    fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  return { env, log, mark, read, codexHome }
}

export const until = async (fn: () => boolean, ms = 8000) => {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('等不到')
    await new Promise((r) => setTimeout(r, 25))
  }
}
