// 按 UTF-16 长度保守计数，省略标记也占预算，截点避开成对的代理项。
// 对话和接续提醒保留尾部，避免只看到开工时的情况，漏掉最后的结论。
export function shorten(text: string, limit: number, tail = 0) {
  if (text.length <= limit) return text
  const omitted = '\n［已省略］\n'
  const first = text.slice(0, limit - omitted.length - tail).replace(/[\uD800-\uDBFF]$/, '')
  return first + omitted + (tail ? text.slice(-tail).replace(/^[\uDC00-\uDFFF]/, '') : '')
}

export const REPORT_LIMIT = 12000
export const MATERIAL_LIMIT = 48000
export const RECENT_LIMIT = 12000
export const NOTICE_LIMIT = 2000

// 写日报比写交接稿长，四种大脑共用同一个总时限。
export const DAILY_TIMEOUT = 5 * 60_000
