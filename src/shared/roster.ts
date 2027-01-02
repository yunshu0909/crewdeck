import type { Look } from './types'

// 总管管员工（#168）：分部门、删员工、找回来。窗口和主进程共用的卡片样子。

/** 删除卡里的一行。 */
export interface RosterPerson {
  /** 员工文件夹名：点「去找它」、✕、再试都用它认。 */
  id: string
  名字: string
  外形?: Look
  /** 忙：这次不删；删了 / 没删 / 重名 / 回来了 / 走了（回来过，现在又不在了）/ 看不清（回没回来这会儿认不准，不给按钮）：点完以后这一行怎么样。 */
  态: '等' | '忙' | '删了' | '没删' | '重名' | '回来了' | '走了' | '看不清'
  小字: string
  /** 卡上写着会一起关掉的分身；点「删除」时原样带回来，多了少了就不删这位。 */
  分身: string[]
}
/** 换部门的一行：从哪到哪，空的是没分部门。 */
export interface RosterMove { 名字: string; 原: string; 到: string; 新建?: true }
export type RosterCard = { 卡: string; 时间: string } & (
  | { 类: '部门'; 题: string; 说?: string; 行: RosterMove[]; 态: '能撤' | '撤了' | '撤不了' }
  | { 类: '删除'; 态: '等' | '删着' | '没删' | '换了' | '完'; 人: RosterPerson[] }
  /** 一位一张。原因：点了没回来是为什么；小字照旧写着哪天删的、资料在哪，分得清是谁。放在：小字里写着的那个文件夹，点「找回来」时原样带回来。 */
  | { 类: '找回'; 态: '等' | '没找' | '没回来' | '回来了' | '走了' | '看不清'; 谁: Pick<RosterPerson, 'id' | '名字' | '外形' | '小字'> & { 原因?: string; 放在?: string } }
)
export type RosterAct =
  | { 做: '撤销'; 卡: string }
  | { 做: '去掉'; 卡: string; 谁: string }
  | { 做: '算了'; 卡: string }
  | { 做: '删除'; 卡: string; 人: { id: string; /** 卡上写的名字：点下去时改了名的先不删 */ 名字: string; 分身: string[] }[] }
  | { 做: '再试'; 卡: string; 谁: string; 名字: string; 分身: string[] }
  | { 做: '找回'; 卡: string; 谁: string; /** 卡上写的资料在哪：挪过了先不动 */ 放在?: string }

/** 这两种卡不是对话里的一条，没有序号：点左边那行照这个找到它（长期页的卡是 0）。 */
export const ROSTER_SEQ = { 删除: -1, 找回: -2 } as const

/** 删掉的资料放哪，写在卡上和确认框里的是同一句。 */
export const KEPT_NOTE = '对话、记忆都挪到「删掉的员工」文件夹，一直留着，跟总管说一声就能找回来。例行任务会停。'
/** 找回卡上点之前说清的。 */
export const BACK_NOTE = '以前的对话、记忆、部门都在。回来以后，例行任务到点就接着跑。'

/** 左边「等你的」那一行写什么：几位的先写几位。 */
export const askText = (people: Pick<RosterPerson, '名字' | '态'>[]): string => {
  const names = people.filter(p => p.态 === '等').map(p => p.名字)
  return (names.length > 1 ? `${names.length} 位：` : '') + names.join('、')
}
