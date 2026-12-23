// 旧进程可能还会回话，删换过的值在本次应用退出前也继续打码。只在主进程内存里保留。
const known = new Set<string>()
export const KEY_MASK = '••••（已打码）'
let ordered: string[] = []
let longValues: string[] = []

export const hasProtectedKeys = () => known.size > 0

export function protect(value: string) {
  if (!value || known.has(value)) return
  known.add(value)
  ordered = [...known].sort((a, b) => b.length - a.length)
  // 年月、UUID 小段、目录名和大脑名（最长 claude）易重名。只在协议字段里排除这些短值。
  longValues = ordered.filter(s => [...s].length > 6)
}

const word = /[\p{L}\p{N}_]/u

export function maskKeys(text: string, mode?: 'reference'): string {
  for (const value of mode === 'reference' ? longValues : ordered) {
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

// 仅放行协议字段。未知字段按正文处理，不能因内容恰好像时间或路径就漏掉。
const control = new Set(['t', '类', '种类', '状态', '操作', '方式', '结案', 'kind'])
const timestamps = new Set(['时间', '开始', '结束', '交代于', '老板上次发话', '卡住初见于', '卡住于', '尝试于'])
const metadata = new Set([
  'UUID', 'uuid', 'id', 'itemId', '员工', '本人', '消息ID', '会话', '轮', '实例', 'variable', '身份',
  '卡', '步骤号', 'sessionId', 'threadId', 'turnId', 'request', '组id', '凭据', '指纹',
  '接续项目', '会话摘要', '原文摘要', '核对凭据', '过目凭据',
  ...timestamps, '时刻', '改于', 'at', '组长启动', 'started', '日志路径',
  '日期', '更新时间', '定稿时刻', '从时刻', '今天', '起算时刻', '起算日', '最近一条警告时间',
  '目录', '工作目录', '员工文件夹', '文件夹', '路径', '根', '验收页', 'path', 'cwd',
  '脑', '主脑', '大脑', '实际大脑', '当前大脑', '现在', '新的', 'brain', '模型', '实际模型', '默认模型', '思考', '实际思考'
])
const identifiers = new Set(['能换成', '能换', '接上了', '待答', '名单', '思考', '变了', '换人'])
const bodies = new Set(['内容', '原文', '错误', '结果', '文本', 'text', 'message', 'error'])

const isoTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const processTime = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) +\d{1,2} \d\d:\d\d:\d\d \d{4}$/

// 进程登记和台账时间只认机器格式。同名正文仍要打码，合法引用也要检查长值。
function matchesMetadata(field: string, value: string, parent?: object) {
  if (field === '组长启动' || field === 'started') return processTime.test(value)
  if (timestamps.has(field)) return isoTime.test(value)
  if (field === '日志路径') return value.startsWith('/')
  // 名单等标识数组没有父对象。独立的 id 要区分会话、员工、模型和普通文字。
  if (field === 'id' && parent) {
    return 'brain' in parent || '名字' in parent || 'name' in parent || '员工' in parent ||
      '事' in parent || '文字' in parent || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
  }
  return true
}

export function maskFields<T>(data: T, context?: 'ledger'): T {
  if (!ordered.length) return data
  function visit(value: unknown, field: string, body: boolean, parent?: object): unknown {
    if (typeof value === 'string') {
      // 跑命令的「种类」由员工自由填写，其他协议里的同名字段是枚举。
      if (body || (field === '种类' && parent && '类型' in parent && parent.类型 === '命令')) return maskKeys(value)
      if (control.has(field) || (field === '类型' && value === '命令')) return value
      if (!metadata.has(field)) return maskKeys(value)
      // 长值撞上外部标识或路径，界面遮盖，台账拒写，绝不持久化改坏的引用。
      const safe = maskKeys(value, 'reference')
      if (safe !== value && context === 'ledger') throw new Error('台账标识或路径含有密钥，没覆盖原台账')
      return matchesMetadata(field, value, parent) ? safe : maskKeys(value)
    }
    if (Array.isArray(value)) {
      const key = identifiers.has(field) ? 'id' : ''
      return value.map(item => visit(item, key, body))
    }
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k, body || bodies.has(k), value)]))
    return value
  }
  return visit(data, '', false) as T
}
