import type { SelfWork, TrayTask } from '../../shared/types'
import type { LiveView } from './Timeline'

/**
 * #139（定稿 specs/员工接着干活的显示/定稿/）：后台活交回后员工自己那一轮还没开口时，
 * 不满 20 秒或一步都没开始写「在核对交回的 N 件」；之后照普通一轮那套写法（doingParts）写在干什么。
 */
export const SELF_ROW = 0

export const selfChecking = (w: SelfWork): string => w.件数 ? `在核对交回的 ${w.件数} 件` : '在看后台的活'

/** 满 20 秒、已经开始做事：换成和普通一轮一样的写法；否则还写核对那句。 */
export function selfLive(w: SelfWork): LiveView | undefined {
  if (!w.显示 || !(w.在跑 || w.刚做完 || w.进度)) return undefined
  return {
    text: '',
    steps: w.在跑 ? [{ itemId: 'self', 种类: w.在跑.种类, 标题: w.在跑.标题, 最后一行: w.在跑.最后一行 ?? '', 开始: w.在跑.开始, 第: w.在跑.第 }] : [],
    n: w.步数,
    ...(w.进度 ? { 进度: w.进度, 进度在第: w.进度在第 ?? 0 } : {}),
    ...(w.刚做完 ? { last: w.刚做完 } : {})
  }
}

/** 托盘那一行和点开的右侧进度面板用同一件：编号 0 不和台账里的活撞（台账从 1 编起）。 */
export function selfTask(w: SelfWork, what: string, panel = false): TrayTask {
  return {
    编号: SELF_ROW, 标题: panel ? `${w.名字} · 帮手交回后接着干的活` : `${w.名字} · ${what}`,
    状态: '在做', 进度: what, 大脑: w.大脑, 开始: w.开始, 记录: w.记录
  }
}
