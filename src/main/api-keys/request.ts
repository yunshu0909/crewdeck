import { randomUUID } from 'node:crypto'
import type { KeyRequest } from '../../shared/api-keys'
import { maskKeys } from './mask'
import { validateKey, type ApiKeys } from './store'

// 仅接受正式回复末尾的独立行。卡片没有值字段，命令输出和员工传来的值都不能提交。
export function keyRequest(text: string, keys: ApiKeys): { text: string; request?: KeyRequest } {
  const match = /(?:^|\n)存一把密钥[:：][ \t]*([^\n·]+?)[ \t]*·[ \t]*([A-Za-z_][A-Za-z0-9_]*)\s*$/u.exec(text)
  if (!match) return { text }
  const name = match[1]!.trim()
  const variable = match[2]!
  try {
    validateKey(name, variable)
    if (maskKeys(name) !== name || maskKeys(variable) !== variable) return { text }
    const old = keys.list().find(row => row.variable === variable)
    return {
      text: text.slice(0, match.index).trimEnd(),
      request: { id: randomUUID(), name, variable, previous: old?.name, expected: old?.time }
    }
  } catch {
    return { text }
  }
}
