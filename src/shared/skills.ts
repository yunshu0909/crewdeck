import type { BrainId } from './types'

export type InstallState = '装好了' | '没装全' | '没装' | '装了但读不出' | '认不全（撞名）' | '这家没装'
export type Kind = '技能' | '插件'

export interface ToolItem {
  id: string
  kind: Kind
  name: string
  description: string
  states: Record<BrainId, InstallState>
  installed: Partial<Record<BrainId, string[]>>
  modules: { name: string; text: string }[]
  users: { id: string; name: string }[]
}

export interface Catalog {
  items: ToolItem[]
  absent: { employee: string; name: string; kind: Kind }[]
}

/** 只有部分安装时列出具体缺项，整包缺失仍沿用原有补齐提示。 */
export function missingModules(item: ToolItem, brain: BrainId) {
  if (item.states[brain] !== '没装全') return []
  return item.modules.map(m => m.name).filter(name => !item.installed[brain]?.includes(name))
}
