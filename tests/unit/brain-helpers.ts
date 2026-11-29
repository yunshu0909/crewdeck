import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FAKE_CODEX = fileURLToPath(new URL('../fakes/fake-codex.mjs', import.meta.url))

/** 假 Codex 的日志和标记目录。 */
export function fakeEnv(extra: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-fake-'))
  const log = path.join(dir, 'log.jsonl')
  const mark = path.join(dir, '标记')
  fs.mkdirSync(mark)
  const codexHome = path.join(dir, 'codex-home')
  fs.mkdirSync(codexHome)
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: codexHome, FAKE_LOG: log, FAKE_MARK_DIR: mark, ...extra }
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
