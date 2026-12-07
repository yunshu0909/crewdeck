import { redact } from '../conversation/redact'

/** R10 外部程序报的错 → 一句原因：先对整段打码（钥匙、令牌、带密码的网址），再取第一行、限 80 字。 */
export function whyOf(who: string, err: unknown): string {
  const raw = String((err as Error)?.message ?? err ?? '')
  const line = redact(raw).split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? ''
  if (!line) return `${who} 报错`
  return `${who} 报错：${line.length > 80 ? `${line.slice(0, 80)}…` : line}`
}
