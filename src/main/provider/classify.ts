// Claude Code 第三方模型接入 · 一次调用结果的判定。
// 把退出码、标准输出、标准错误、是否超时判成「可用 / 不可用 + 原因」。
// 原因五种：Key 无效、余额不足、没有这个模型、连不上/超时、其他。
// Claude Code 会把上游错误包在「成功」JSON 里（result 以 API Error: 开头），要看内容判，不能只看退出码。
// 消息里的 Key 片段一律换成 ***，再截到 60 字。

export type FailReason = 'key' | 'balance' | 'model' | 'net' | 'other'

export interface Verdict {
  ok: boolean
  reason: FailReason | null
  message: string | null
}

const MESSAGE_MAX = 60

/** 去掉疑似密钥的片段，再截断。 */
export function sanitize(text: unknown): string {
  const firstLine = String(text || '').split('\n').find((l) => l.trim()) || ''
  const cleaned = firstLine
    .replace(/sk-[A-Za-z0-9_-]*/g, '***')
    .replace(/[A-Za-z0-9_-]{16,}/g, '***')
    .trim()
  return cleaned.length > MESSAGE_MAX ? cleaned.slice(0, MESSAGE_MAX - 1) + '…' : cleaned
}

/** 解析标准输出里的结果 JSON：先整体，再逐行从后往前找。 */
function parseResult(stdout: string): Record<string, unknown> | null {
  const text = String(stdout || '').trim()
  if (!text) return null
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    // 不是整段 JSON，往下逐行找
  }
  const lines = text.split('\n').reverse()
  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      if (obj && obj.type === 'result') return obj
    } catch {
      // 这一行不是 JSON
    }
  }
  return null
}

function classifyApiError(text: string): Verdict {
  const status = Number((String(text).match(/API Error:\s*(\d{3})/) || [])[1])
  if (status === 401 || status === 403 || /authentication|invalid api key|unauthorized/i.test(text)) {
    return { ok: false, reason: 'key', message: null }
  }
  if (status === 402 || /insufficient balance|余额不足/i.test(text)) {
    return { ok: false, reason: 'balance', message: null }
  }
  if ([400, 404, 422].includes(status) && /model/i.test(text)) {
    return { ok: false, reason: 'model', message: null }
  }
  if (status === 429 || /rate.?limit|限流/i.test(text)) {
    return { ok: false, reason: 'other', message: sanitize(text) }
  }
  return { ok: false, reason: 'other', message: sanitize(text) }
}

const NET_RE = /connection error|ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up/i

/** 判定一次调用。 */
export function classifyResult(input: { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }): Verdict {
  if (input.timedOut) return { ok: false, reason: 'net', message: null }
  const res = parseResult(input.stdout)
  if (res && res.type === 'result') {
    const text = typeof res.result === 'string' ? res.result : ''
    if (text.startsWith('API Error:')) return classifyApiError(text)
    const hasOutput = text.trim().length > 0 || (res.structured_output !== undefined && res.structured_output !== null)
    if (input.exitCode === 0 && res.is_error !== true && res.subtype === 'success' && hasOutput) {
      return { ok: true, reason: null, message: null }
    }
    const why = text || String(res.subtype || input.stderr || '')
    if (NET_RE.test(why)) return { ok: false, reason: 'net', message: null }
    return /API Error:/.test(why) ? classifyApiError(why) : { ok: false, reason: 'other', message: sanitize(why) }
  }
  if (NET_RE.test(String(input.stderr))) return { ok: false, reason: 'net', message: null }
  if (/API Error:/.test(String(input.stderr))) return classifyApiError(input.stderr)
  return {
    ok: false,
    reason: 'other',
    message: sanitize(input.stderr) || (input.exitCode === 0 ? '没有拿到结果' : `退出码 ${input.exitCode}`)
  }
}