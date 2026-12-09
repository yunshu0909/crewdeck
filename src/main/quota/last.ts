import { 数都还新, type 有数卡, type 额度卡, type 额度窗口 } from '../../shared/quota'
import { afterQuotaDirReset, readQuotaFile, writeQuotaFile } from './store'

// 问题池 #66：Codex、Antigravity 最近一次成功查到的额度（旧数），和「最近一次查询尝试」的内存记录。
// 旧数放 Crewdeck 状态目录的「额度」里（和 Claude Code 那份并排），只写额度数字、刷新时间、查询时间、档位名
// 和窗口名（Antigravity 的「组名 · 周期」整串，重启后才分得清哪行是哪组）；不写会话号、账号、邮箱、令牌。
// 读坏、形状不对、时间离谱都当没有，从不往外抛。

export type 缓存脑 = 'codex' | 'agy'

/** 查到了、还能看的数 10 分钟内不重查（2026-12-07 老板定，原来 60 秒）。窗口测试用 CREWDECK_QUOTA_AGAIN_MS 缩短，只有测试模式认这个变量。 */
export const AGAIN_MS =
  process.env.CREWDECK_TEST === '1' && Number(process.env.CREWDECK_QUOTA_AGAIN_MS) > 0 ? Number(process.env.CREWDECK_QUOTA_AGAIN_MS) : 600_000
/** 失败、没登录、没订阅、查到的数有窗口已过刷新时间：照原来 60 秒后就能重查（卡上写的「下次打开再查」「去终端登录」才不是假的）。 */
export const 重试_MS = Math.min(60_000, AGAIN_MS)

const FILE: Record<缓存脑, string> = { codex: 'codex.json', agy: 'agy.json' }
/** 1970–2100；超出这个范围的时间当坏文件，免得日期格式化被离谱时间戳弄坏。 */
const 最晚时间 = 4102444800000
/** 窗口名：中文组名 + 周期的整串也收；只收正常文字、数字、空格和几个标点，最长 40 字。 */
const 窗口名 = /^[\p{L}\p{N} ·%+._()-]{1,40}$/u

const 合法时间 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 最晚时间
const 合法文字 = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 40

/** 存盘用的窗口名：整串留着（组名 + 周期）；整串不合规就只留周期名，再不行才写「额度」，数字照存。 */
function 存名(name: string): string {
  const v = name.trim()
  if (窗口名.test(v)) return v
  const period = v.split(' · ').pop()?.trim() ?? ''
  return 窗口名.test(period) && period ? period : '额度'
}

function 读窗口(v: unknown): 额度窗口 | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (!合法文字(o.名) || !窗口名.test(o.名)) return undefined
  if (typeof o.剩 !== 'number' || !Number.isFinite(o.剩) || o.剩 < 0 || o.剩 > 100) return undefined
  if (o.刷新于 !== undefined && !合法时间(o.刷新于)) return undefined
  return { 名: o.名, 剩: o.剩, ...(o.刷新于 !== undefined ? { 刷新于: o.刷新于 } : {}) }
}

/** 读旧数。坏文件、缺字段、多出怪东西都当没有。 */
export function 读旧数(脑: 缓存脑): 有数卡 | undefined {
  const raw = readQuotaFile<unknown>(FILE[脑])
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  if (!合法时间(o.时刻)) return undefined
  let 档位: string | undefined
  if (o.档位 !== undefined) {
    if (!合法文字(o.档位)) return undefined
    档位 = o.档位
  }
  if (!Array.isArray(o.窗口) || o.窗口.length === 0 || o.窗口.length > 8) return undefined
  const 窗口: 额度窗口[] = []
  for (const v of o.窗口) {
    const w = 读窗口(v)
    if (!w) return undefined
    窗口.push(w)
  }
  return { 状态: '有数', ...(档位 ? { 档位 } : {}), 窗口, 来源: '查的', 时刻: o.时刻 }
}

/** 成功查到才记。写下去的东西先按读的规矩洗一遍，自己写的文件一定读得回来。 */
export function 写旧数(脑: 缓存脑, card: 额度卡): void {
  if (card.状态 !== '有数') return
  try {
    const 窗口 = card.窗口
      .slice(0, 8)
      .map((w) => ({
        名: 存名(w.名),
        剩: Math.min(100, Math.max(0, Math.round(w.剩 * 1e6) / 1e6)),
        ...(合法时间(w.刷新于) ? { 刷新于: w.刷新于 } : {})
      }))
      .filter((w) => 读窗口(w))
    if (!窗口.length) return
    const 档位 = 合法文字(card.档位) ? card.档位 : undefined
    writeQuotaFile(FILE[脑], { 时刻: 合法时间(card.时刻) ? card.时刻 : Date.now(), ...(档位 ? { 档位 } : {}), 窗口 })
  } catch {
    // 记不下只是少了这份旧数
  }
}

/** 删掉一家的旧数（没登录、没有订阅额度、认出换号时）。 */
export function 清旧数(脑: 缓存脑): void {
  try {
    writeQuotaFile(FILE[脑], undefined)
  } catch {
    // 删不掉也只是下次读不到
  }
}

interface 尝试 {
  at: number
  card: 额度卡
}
const attempts = new Map<缓存脑, 尝试>()

// 换状态目录（单元测试每件换一个）就清掉内存里的尝试，免得上一件的数漏到下一件
afterQuotaDirReset(() => attempts.clear())

/** 记下这一次查询的结果（成功、失败都算；失败也算一次尝试，10 分钟内不再重起程序）。 */
export function 记尝试(脑: 缓存脑, at: number, card: 额度卡): void {
  attempts.set(脑, { at, card })
}

/** 不久前查过就交出当时的结果：查到的数每个窗口都没到刷新时间的 10 分钟内，别的（失败、没登录、有窗口已过刷新时间）60 秒内；超过算没查过。 */
export function 取尝试(脑: 缓存脑, now: number): 额度卡 | undefined {
  const a = attempts.get(脑)
  if (!a) return undefined
  return now - a.at < (数都还新(a.card, now) ? AGAIN_MS : 重试_MS) ? a.card : undefined
}

/** 这次运行里查过没有（哪怕已经过了 10 分钟）。App 重启后没有记录，才看旧数自己的时刻。 */
export function 有尝试记录(脑: 缓存脑): boolean {
  return attempts.has(脑)
}

/** 认出换号等要当场作废时，连「刚查过」的内存记录一起忘掉。 */
export function 忘尝试(脑: 缓存脑): void {
  attempts.delete(脑)
}
