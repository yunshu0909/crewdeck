import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DeepSeek计费 } from '../../shared/quota'

// DeepSeek Harness 的额度 Crewdeck 不查（问题池 #62）：它按量还是套餐由它自己的供应商和账户决定。
// 额度页照桌面版配置里默认供应商的地址显示套餐或按量付费。
// 只读「默认模型」的 provider 和它的地址，不碰钥匙、不起程序。读不到、读不懂就写中性说法。

/** 它自己设置里「默认模型」那一项的编号。 */
const DEFAULT_ENTRY = 'agent-default-model'
/** DeepSeek 官方那家（按量）。 */
const OFFICIAL = 'deepseek-official'
/** 千帆以专用端点区分 Token Plan 和 Coding Plan。 */
const PLAN_PATH = /\/(tokenplan|coding)(?:\/|$)/i
/** 千帆的域名（通用端点前面那段是 /v2，按量）。 */
const QIANFAN_HOST = /(?:^|\.)qianfan\.baidubce\.com$/i
/** DeepSeek 官方按量端点。 */
const OFFICIAL_HOST = /(?:^|\.)api\.deepseek\.com$/i

/** 只拆出地址的域名和路径；拆不出返回 undefined。 */
function splitUrl(url: string): { host: string; path: string } | undefined {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url.trim())
  return m ? { host: m[1]!.toLowerCase(), path: m[2] ?? '' } : undefined
}

/** 从桌面版配置（YAML）里只取「默认模型」的 provider。没有这一项=none（可能别处另有默认）；有但读不出=invalid。 */
export function providerFromPatch(text: string): string | 'none' | 'invalid' {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => new RegExp(`^-\\s+id:\\s*['"]?${DEFAULT_ENTRY}['"]?\\s*$`).test(l.trim()))
  if (start < 0) return 'none'
  for (const line of lines.slice(start + 1)) {
    // 下一条配置项：这一项到此为止
    if (line.trimStart().startsWith('- ')) break
    const m = /^\s+provider:\s*['"]?([^'"\s#]+)/.exec(line)
    if (m) return m[1]!
  }
  return 'invalid'
}

/** 默认模型用的供应商在配置里写了哪个 API 地址。套餐由专用地址和专用密钥区分，不能只看供应商 ID。 */
export function baseUrlOf(text: string, provider: string): string | undefined {
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const key = /^(\s+)([A-Za-z0-9._-]+):\s*$/.exec(lines[i] ?? '')
    if (!key || key[2] !== provider) continue
    const indent = key[1]!.length
    for (const next of lines.slice(i + 1)) {
      if (!next.trim() || /^\s*#/.test(next)) continue
      // 同级或更靠外的下一项：这个供应商的定义到头了
      if (/^\s*/.exec(next)![0].length <= indent) break
      const url = /^\s+baseURL:\s*['"]?([^'"\s#]+)/.exec(next)
      if (url) return url[1]
    }
  }
  return undefined
}

/** 它「你的 DeepSeek Harness 目录」在哪。测试模式没指定就不读这台电脑上真的那份。 */
function dshHome(env: NodeJS.ProcessEnv): string | undefined {
  if (env.CREWDECK_DSH_HOME) return path.resolve(env.CREWDECK_DSH_HOME)
  return env.CREWDECK_TEST === '1' ? undefined : path.join(os.homedir(), '.dsh')
}

/** 额度页 DeepSeek 那一行按哪档写。读不到文件、读不懂配置都算「不知道」。 */
export function dshBilling(env: NodeJS.ProcessEnv = process.env): DeepSeek计费 {
  const home = dshHome(env)
  if (!home) return '不知道'
  let text: string
  try {
    text = fs.readFileSync(path.join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
  } catch (err) {
    // 没有桌面版配置：它照自己的官方默认走，就是按量；别的读不了（权限、是个目录）不能当成没配置
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? '按量' : '不知道'
  }
  const provider = providerFromPatch(text)
  // 文件在、却没写默认模型这一项：别处的设置可能另有默认，不能当成官方按量；读不懂也一样
  if (provider === 'none' || provider === 'invalid') return '不知道'
  // 计费先看它自己配的地址（内置的 DeepSeek 供应商也可能被填上千帆套餐地址），再看供应商 ID
  const parsed = splitUrl(baseUrlOf(text, provider) ?? '')
  if (parsed) {
    if (QIANFAN_HOST.test(parsed.host)) {
      const plan = PLAN_PATH.exec(parsed.path)?.[1]?.toLowerCase()
      if (plan === 'coding') return 'Coding Plan'
      if (plan === 'tokenplan') return 'Token Plan'
      return '千帆按量'
    }
    if (OFFICIAL_HOST.test(parsed.host)) return '按量'
    // 别家供应商（智谱、Kimi、网关）：认不出，写中性
    return '不知道'
  }
  // 没写地址：内置的 DeepSeek 供应商照它自己的官方默认走，是按量；别家认不出
  return provider === OFFICIAL ? '按量' : '不知道'
}