import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Vault } from './store'

type Reply = { status: 'ok'; data: string } | { status: 'missing' | 'duplicate' | 'denied' | 'failed' }

function call(action: string, variable: string, value?: string): Promise<Reply> {
  const helper = fileURLToPath(new URL('./crewdeck-keychain', import.meta.url))
  return new Promise(resolve => {
    const proc = execFile(helper, [action, variable], {
      env: {}, timeout: 60000, maxBuffer: 65536, encoding: 'utf8'
    }, (err, data) => {
      if (!err) return resolve({ status: 'ok', data })
      // 与 native/api-keys.m 对应。超时、信号、助手启动失败都不能算缺失。
      switch (err.code) {
        case 2: return resolve({ status: 'missing' })
        case 3: return resolve({ status: 'denied' })
        case 4: return resolve({ status: 'duplicate' })
        default: return resolve({ status: 'failed' })
      }
    })
    proc.stdin?.on('error', () => { /* 进程退出时统一处理 */ })
    proc.stdin?.end(value)
  })
}

export function keychain(test: boolean): Vault {
  if (test) {
    const memory = new Map<string, string>()
    return {
      read: async key => {
        if (key === process.env.CREWDECK_TEST_KEY_DENIED) throw new Error('denied')
        return memory.get(key)
      },
      write: async (key, value, replace) => {
        if (memory.has(key) !== replace) return replace ? 'missing' : 'duplicate'
        memory.set(key, value)
      },
      remove: async key => { if (!memory.delete(key)) return 'missing' }
    }
  }
  return {
    async read(key) {
      const reply = await call('read', key)
      if (reply.status === 'ok') return reply.data
      if (reply.status !== 'missing') throw new Error(reply.status)
      return undefined
    },
    async write(key, value, replace) {
      const { status } = await call(replace ? 'replace' : 'add', key, value)
      if (status === 'missing' || status === 'duplicate') return status
      if (status !== 'ok') throw new Error(status)
    },
    async remove(key) {
      const { status } = await call('remove', key)
      if (status === 'missing') return status
      if (status !== 'ok') throw new Error(status)
    }
  }
}
