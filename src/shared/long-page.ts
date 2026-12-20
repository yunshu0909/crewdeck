export const titles = ['老板的规矩和偏好', '项目里定下的', '还生效的委托', '东西在哪']
export const blankPage = titles.map(t => '### ' + t).join('\n\n') + '\n'

export interface PageChange { name: string; before: string; after?: string }
export interface PageCard {
  id: string
  类型: '过目' | '改动'
  时间: number
  全文: string
  原条数?: number
  变化: PageChange[]
  缺标题?: boolean
}
export type DraftStatus =
  | { 状态: '在整理'; 时间: number; 原因?: undefined }
  | { 状态: '没整理好'; 时间: number; 原因: string; 超时?: boolean }

export interface PageView {
  整理?: DraftStatus
  已拒绝?: boolean
  有旧档?: boolean
  全文?: string
  修改时间?: number
  卡?: PageCard
  提示?: string
  重建提示?: string
  读失败?: boolean
}

export function entry(line: string) {
  const match = /^[-*]\s+\*\*(.+?)\*\*\s*[:：]\s*(.*)$/.exec(line.trim())
  return match ? { name: match[1]!.trim(), text: match[2]! } : undefined
}

// 保留没有按条目格式写的行，展开全文时也能看见。
export function parsePage(body: string) {
  const sections = titles.map(title => ({ title, lines: [] as string[], present: false }))
  let current: typeof sections[number] | undefined
  for (const line of body.split(/\r?\n/)) {
    const heading = /^###\s+(.+)$/.exec(line.trim())
    if (heading && titles.includes(heading[1]!)) {
      current = sections[titles.indexOf(heading[1]!)]!
      current.present = true
    } else if (line.trim()) current?.lines.push(line)
  }
  return sections
}
