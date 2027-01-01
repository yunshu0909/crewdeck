import { fourTotal, normalizeFour, type DayBrain, type DayFile, type DayRows, type DaySession, type Four } from './types'

// 按月看（#167）：把几天的日文件加成一份，分身归并、来路、模型都照看一天的办法算，不另写一套口径。
// 只在内存里加，不写回日文件；总计由外面照柱子加，这里不给。

const plus = (a: unknown, b: unknown): Four => {
  const x = normalizeFour(a)
  const y = normalizeFour(b)
  return { 输入: x.输入 + y.输入, 缓存读: x.缓存读 + y.缓存读, 缓存写: x.缓存写 + y.缓存写, 输出: x.输出 + y.输出 }
}

export function mergeDays(files: DayFile[]): DayRows {
  const 员工: DayFile['员工'] = {}
  const sessions = new Map<string, DaySession>()
  for (const file of files) {
    for (const [identity, row] of Object.entries(file.员工 ?? {})) {
      const to = (员工[identity] ??= { 名字: row?.名字, 大脑: {}, 合计: plus(undefined, undefined) })
      // 名字用最近一天的
      if (row?.名字) to.名字 = row.名字
      to.合计 = plus(to.合计, row?.合计)
      for (const [brain, b] of Object.entries(row?.大脑 ?? {})) {
        const into: DayBrain = (to.大脑[brain] ??= { 模型: {}, 合计: plus(undefined, undefined) })
        into.合计 = plus(into.合计, b?.合计)
        for (const [model, routes] of Object.entries(b?.模型 ?? {})) {
          const leaves = (into.模型[model] ??= {})
          for (const [route, leaf] of Object.entries(routes ?? {})) leaves[route] = plus(leaves[route], leaf)
        }
      }
    }
    // 同一段对话跨几天只算一段
    for (const s of Array.isArray(file.会话小计) ? file.会话小计 : []) {
      const key = [s.员工身份, s.大脑, s.会话号, s.来路, s.层级].join('\0')
      const n = typeof s.总量 === 'number' && Number.isFinite(s.总量) ? s.总量 : fourTotal(normalizeFour(s))
      const old = sessions.get(key)
      if (old) old.总量 += n
      else sessions.set(key, { ...s, 总量: n })
    }
  }
  return { 员工, 会话小计: [...sessions.values()] }
}
