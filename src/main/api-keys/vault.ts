import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Vault } from './store'

function call(action: string, variable: string, value?: string): Promise<string> {
  const helper = fileURLToPath(new URL('./crewdeck-keychain', import.meta.url))
  return new Promise((resolve, reject) => {
    const proc = execFile(helper, [action, variable], {
      env: {}, timeout: 60000, maxBuffer: 65536, encoding: 'utf8'
    }, (err, data) => err ? reject(new Error('钥匙串不可用')) : resolve(data))
    proc.stdin?.on('error', () => { /* 进程退出时统一处理 */ })
    proc.stdin?.end(value)
  })
}

export function keychain(test: boolean): Vault {
  if (test) {
    const memory = new Map<string, string>()
    return {
      read: async key => memory.get(key),
      write: async (key, value) => { memory.set(key, value) },
      remove: async key => { memory.delete(key) }
    }
  }
  return {
    read: key => call('read', key),
    write: async (key, value, replace) => { await call(replace ? 'replace' : 'add', key, value) },
    remove: async key => { await call('remove', key) }
  }
}
