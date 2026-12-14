// 旧进程可能还会回话，删换过的值在本次应用退出前也继续打码。只在主进程内存里保留。
const known = new Set<string>()
export const KEY_MASK = '••••（已打码）'
let ordered: string[] = []

export const hasProtectedKeys = () => known.size > 0

export function protect(value: string) {
  if (!value || known.has(value)) return
  known.add(value)
  ordered = [...known].sort((a, b) => b.length - a.length)
}

const word = /[\p{L}\p{N}_]/u

export function maskKeys(text: string): string {
  for (const value of ordered) {
    if (!text.includes(value)) continue
    if ([...value].length > 4) text = text.replaceAll(value, KEY_MASK)
    else {
      // 短值只认独立的一段，别把单字、数字在整篇文章里的每次出现都打掉。
      text = text.replaceAll(value, (_, i: number) =>
        word.test(text[i - 1] ?? '') || word.test(text[i + value.length] ?? '') ? value : KEY_MASK)
    }
  }
  return text
}

/** 流式文字可能正好断在密钥中间。暂不发末尾还无法判断的一段。 */
export function safeStream(text: string): string {
  const safe = maskKeys(text)
  let end = safe.length
  for (const value of ordered) {
    const start = Math.max(0, safe.length - value.length + 1)
    let i = safe.indexOf(value[0]!, start)
    while (i >= 0 && i < end) {
      if (value.startsWith(safe.slice(i))) {
        end = i
        break
      }
      i = safe.indexOf(value[0]!, i + 1)
    }
  }
  return safe.slice(0, end)
}

// 这些是协议中的枚举，不是正文。短值偶然和它们重名不能改坏消息类型或台账格式。
const control = new Set(['t', '类', '种类', '状态', '操作', '方式', '脑', '主脑', '实际大脑', '当前大脑', '结案'])
export function maskFields<T>(data: T): T {
  if (!ordered.length) return data
  if (typeof data === 'string') return maskKeys(data) as T
  if (Array.isArray(data)) return data.map(maskFields) as T
  if (data && typeof data === 'object' && Object.getPrototypeOf(data) === Object.prototype)
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, control.has(k) && typeof v === 'string' ? v : maskFields(v)])) as T
  return data
}
