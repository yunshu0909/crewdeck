// 部门（#147）：侧栏左边那条筛选。窗口和主进程共用的类型和起名规矩。
// 「名单」「员工」「身份」这几个字段名照 api-keys/mask.ts 的标识字段起，回窗口时不会被当正文打码。

/** 一个人：文件夹名加文件夹身份一起认，同名换了人就不是同一位。 */
export interface DeptPerson {
  员工: string
  身份: string
}
export interface Dept {
  id: string
  名字: string
  /** 只给这会儿名册里真有的人；文件夹暂时读不出的不列，记录还留着。 */
  名单: DeptPerson[]
  /** 记录里有、文件夹这会儿读不出的：不画出来，只用来认出他回来了、核对存得对不对。没有就不带。 */
  缺?: DeptPerson[]
}
export interface DeptState {
  /** 坏了 / 读不出：侧栏照旧一列，说一声。 */
  存档: '好' | '坏了' | '读不出'
  版: number
  部门: Dept[]
  /** 名册里能分部门的人（不含总管、分身）。 */
  在册: DeptPerson[]
}
/** 窗口说「把他从哪挪过来」：现在已经不在那儿了，主进程就不照旧的做。没分部门写 null。 */
export type DeptMove = DeptPerson & { 从: string | null }
/** 「改」里的「该有」：窗口上看着存完会有谁（连同「缺」的）。存出来对不上就不写。 */
export type DeptAction =
  | { 做: '建'; 名字: string; 加: DeptMove[] }
  | { 做: '改'; id: string; 名字?: string; 原名: string; 加: DeptMove[]; 减: DeptPerson[]; 该有: DeptPerson[] }
  | { 做: '挪'; 人: DeptMove; 到: string }
  | { 做: '删'; id: string; 原名: string; 名单: DeptPerson[] }
  | { 做: '排'; id: string; 前: string | null }
  | { 做: '分好'; 部门: { 名字: string; 名单: DeptPerson[] }[] }
  | { 做: '撤销'; 版: number }
export interface DeptReply {
  /** 没做成时给一句能直接显示的话。 */
  没成?: string
  /** 归属变过的人：刷新后可以再点一次。 */
  变了?: string[]
  /** 文件夹换过的人：选择要清掉重选。 */
  换人?: string[]
  /** 建好的那个部门。 */
  新的?: string
  /** 这次真的改了存档：才有得撤销。 */
  写了?: true
  现在: DeptState
}
/** 让总管代分之前：发给谁。能代分时带一个确认号，发之前再核一次。 */
export type DeptAsk = { 能: false; 原因: string } | { 能: true; 发给: string; 直接: boolean; 凭据: string; 人数: number; 读不出: number }
export type DeptDraft =
  | { 成: true; 部门: { 名字: string; 名单: DeptPerson[] }[]; 漏: DeptPerson[] }
  | { 成: false; 原因: string; 停了?: boolean }

export const DEPT_NAME_MAX = 8
const RESERVED = ['全部', '没分部门', '总管', '设置']

export const deptKey = (name: string) => name.normalize('NFKC').trim().toLowerCase()

/** 名字哪里不行；行就返回空串。others 是别的部门的名字。 */
export function deptNameProblem(name: string, others: string[]): string {
  const clean = name.trim()
  if (!clean) return '给它起个名字'
  if ([...clean].length > DEPT_NAME_MAX) return `名字最多 ${DEPT_NAME_MAX} 个字`
  if (RESERVED.some(r => deptKey(r) === deptKey(clean))) return `「${clean}」是现成的名字，换一个`
  if (others.some(o => deptKey(o) === deptKey(clean))) return `已经有「${clean}」了，换一个名字`
  return ''
}

export const samePerson = (a: DeptPerson, b: DeptPerson) => a.员工 === b.员工 && a.身份 === b.身份
