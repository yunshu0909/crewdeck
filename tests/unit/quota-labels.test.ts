import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { quotaPreview } from '../../src/main/quota'
import { setQuotaDir } from '../../src/main/quota/store'
import { parseAgyUsage } from '../../src/main/quota/agy'
import { 读旧数, 写旧数 } from '../../src/main/quota/last'
import { friendlyBrainError } from '../../src/shared/outcome'
import { 数都还新, 显示窗口, type 有数卡 } from '../../src/shared/quota'

// 问题池 #83 / #84：429 限流不能说成额度用完；额度页 DeepSeek 那行按实际计费写；
// Antigravity 卡片认出 5 小时、组名换成中文并落盘、1970 那组当还没开始计时。
// 这里测纯函数和主进程那一层；页面怎么画在 tests/e2e/quota-labels.e2e.ts。

const FAKE_AGY = fileURLToPath(new URL('../fakes/fake-agy.mjs', import.meta.url))
const NOW = Date.parse('2026-12-08T20:55:00+08:00')
const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-quota-labels-${tag}-`))
afterEach(() => setQuotaDir(undefined))

/** 照真机 2026-12-08 `agy usage` 的四行；最后一行刷新时间是 1970（还没开始计时）。 */
const 四行 = [
  'Quota:',
  'Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-15T00:00:00Z',
  'Gemini Models\tFive Hour Limit Remaining\t100%\t2026-12-09T01:00:00Z',
  'Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-12-15T00:00:00Z',
  'Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z'
].join('\n')

const 中文窗口名 = ['Gemini 模型 · 5 小时', 'Gemini 模型 · 每周', 'Claude 和 GPT 模型 · 5 小时', 'Claude 和 GPT 模型 · 每周']

describe('#83 请求太频繁和额度用完分开', () => {
  it('后-01 DeepSeek 的 429 rate limit 报文：说请求太频繁，不说额度用完', () => {
    const raw = '429 token_plan_person_rate_limit_exceeded — Token Plan Person request rate limit exceeded'
    const zh = friendlyBrainError(raw, { 脑: 'dsh' })
    expect(zh).toBe('请求太频繁，暂时限流，这一轮已停住')
    expect(zh).not.toContain('额度用完')
  })

  it('后-01 只留状态码 429、too many requests、rate limit 都算限流', () => {
    for (const raw of ['DeepSeek Messages request failed (429)', 'Error: Too Many Requests', 'request rate limit reached']) {
      expect(friendlyBrainError(raw), raw).toBe('请求太频繁，暂时限流，这一轮已停住')
    }
  })

  it('后-02 真没额度、余额用完仍写额度用完（同句带 rate limit 也算额度）', () => {
    for (const raw of [
      'Error: Insufficient Balance',
      'DeepSeek Messages request failed (402)',
      "You've hit your 5-hour limit · resets 2:10am (Asia/Shanghai)",
      'quota exceeded: rate limit hit',
      // 千帆这类把字样拼在下划线里
      '429 token_plan_person_quota_exceeded — Token Plan Person quota exceeded'
    ]) {
      expect(friendlyBrainError(raw), raw).toContain('额度用完了')
    }
  })

  it('意见 1：千帆限流和月额度用尽都带 type quota_exceeded，按 code 分', () => {
    const rate = '{"code":"token_plan_person_rate_limit_exceeded","type":"quota_exceeded","message":"Token Plan Person request rate limit exceeded"}'
    expect(friendlyBrainError(rate)).toContain('请求太频繁')
    expect(friendlyBrainError(rate)).not.toContain('额度用完')
    const quota = '{"code":"token_plan_person_quota_exceeded","type":"quota_exceeded","message":"Token Plan Person monthly quota exhausted"}'
    expect(friendlyBrainError(quota)).toContain('额度用完了')
    // Harness 摘要、以及只留状态码和业务错误码的版本
    expect(friendlyBrainError('429 token_plan_person_quota_exceeded — Token Plan Person quota exceeded')).toContain('额度用完了')
    expect(friendlyBrainError('request failed (429) token_plan_person_quota_exceeded')).toContain('额度用完了')
    expect(friendlyBrainError('429 token_plan_person_rate_limit_exceeded')).toContain('请求太频繁')
  })

  it('意见 9：Antigravity 只报 429 时也照它自己的 agy usage 说（别把已查到的刷新时间丢掉）', () => {
    const raw = 'Request failed (429)（agy usage：Five Hour Limit Remaining  0%  2026-12-15 08:29）'
    expect(friendlyBrainError(raw, { 脑: 'agy' })).toBe('额度用完了，2026-12-15 08:29 刷新（Antigravity 报的）')
  })

  it('意见 10：限流码后面跟「Try again after 30 seconds」仍算限流，不冒充额度恢复', () => {
    const raw = '429 token_plan_person_rate_limit_exceeded — Token Plan Person request rate limit exceeded. Try again after 30 seconds.'
    expect(friendlyBrainError(raw)).toContain('请求太频繁')
    expect(friendlyBrainError(raw)).not.toContain('额度用完')
  })

  it('意见 2：Antigravity 的限流/429 仍先问它自己的 agy usage——用完说额度、有剩说限流', () => {
    const out = (left: string) => `429 Too Many Requests（agy usage：Weekly Limit Remaining  ${left}%  2026-12-15 08:29）`
    expect(friendlyBrainError(out('0'), { 脑: 'agy' })).toBe('额度用完了，2026-12-15 08:29 刷新（Antigravity 报的）')
    expect(friendlyBrainError(out('62'), { 脑: 'agy' })).toBe('Antigravity 暂时限流（额度还剩 62%），稍后再试：429 Too Many Requests')
  })

  it('后-01 已经写好的中文说明不再翻第二遍', () => {
    const written = '请求太频繁，暂时限流，这一轮已停住'
    expect(friendlyBrainError(written)).toBe(written)
  })

  it('后-03 额度页 DeepSeek 那行：配置成千帆套餐时写套餐，不写按量', () => {
    const home = 写DSH配置('baiduqianfan', 'https://qianfan.baidubce.com/v2/tokenplan/personal')
    const p = quotaPreview('dsh', { env: { CREWDECK_TEST: '1', CREWDECK_BRAIN_DSH: FAKE_AGY, CREWDECK_DSH_HOME: home } })
    expect(p).toEqual({ 卡: { 状态: '不查', 计费: 'Token Plan' }, 更新: false })
  })

  it('后-03 没配桌面版、配的是官方：按量；读坏、别家供应商：不知道', () => {
    const env = (home?: string) => ({ CREWDECK_TEST: '1', CREWDECK_BRAIN_DSH: FAKE_AGY, ...(home ? { CREWDECK_DSH_HOME: home } : {}) })
    const 没有 = tmp('dsh-none')
    expect(quotaPreview('dsh', { env: env(没有) }).卡).toEqual({ 状态: '不查', 计费: '按量' })
    expect(quotaPreview('dsh', { env: env(写DSH配置('deepseek-official')) }).卡).toEqual({ 状态: '不查', 计费: '按量' })
    // 千帆通用端点：按量（余额看千帆）；自定义 ID 接到套餐专用端点也认得出
    expect(quotaPreview('dsh', { env: env(写DSH配置('baiduqianfan', 'https://qianfan.baidubce.com/v2')) }).卡).toEqual({ 状态: '不查', 计费: '千帆按量' })
    expect(quotaPreview('dsh', { env: env(写DSH配置('qianfan-personal', 'https://qianfan.baidubce.com/v2/tokenplan/personal')) }).卡).toEqual({ 状态: '不查', 计费: 'Token Plan' })
    // 体检意见 11/12：内置 DeepSeek 供应商填了千帆套餐地址（含 Anthropic 兼容），也认得出各自的套餐名
    expect(quotaPreview('dsh', { env: env(写DSH配置('deepseek-official', 'https://qianfan.baidubce.com/v2/tokenplan/personal/anthropic')) }).卡).toEqual({ 状态: '不查', 计费: 'Token Plan' })
    expect(quotaPreview('dsh', { env: env(写DSH配置('deepseek-official', 'https://qianfan.baidubce.com/v2/coding')) }).卡).toEqual({ 状态: '不查', 计费: 'Coding Plan' })
    // 供应商 ID 不管叫什么都不算证据：地址是千帆就按千帆，地址是别家就中性
    expect(quotaPreview('dsh', { env: env(写DSH配置('corp-models', 'https://qianfan.baidubce.com/v2')) }).卡).toEqual({ 状态: '不查', 计费: '千帆按量' })
    expect(quotaPreview('dsh', { env: env(写DSH配置('qianfan-backup', 'https://open.bigmodel.cn/api/paas/v4')) }).卡).toEqual({ 状态: '不查', 计费: '不知道' })
    expect(quotaPreview('dsh', { env: env(写DSH配置('corp-models', 'https://gw.example.com/tokenplan/personal')) }).卡).toEqual({ 状态: '不查', 计费: '不知道' })
    // 别家供应商（智谱）：认不出，中性
    expect(quotaPreview('dsh', { env: env(写DSH配置('zhipu', 'https://open.bigmodel.cn/api/paas/v4')) }).卡).toEqual({ 状态: '不查', 计费: '不知道' })
    // 文件在、但根本没写默认模型这一项：别处可能另有默认，不猜按量
    const 没这一项 = 写DSH配置()
    fs.writeFileSync(path.join(没这一项, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: ui-chat\n  config:\n    transcriptView: standard\n')
    expect(quotaPreview('dsh', { env: env(没这一项) }).卡).toEqual({ 状态: '不查', 计费: '不知道' })
    // 千帆 ID 但配置里没写地址：认不出，中性
    const 没地址 = 写DSH配置()
    fs.writeFileSync(path.join(没地址, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: agent-default-model\n  config:\n    provider: baiduqianfan\n')
    expect(quotaPreview('dsh', { env: env(没地址) }).卡).toEqual({ 状态: '不查', 计费: '不知道' })
    // 有默认模型这一项、但供应商那一行读不出：不猜
    const 读坏 = tmp('dsh-bad')
    fs.mkdirSync(path.join(读坏, 'profiles', 'desktop'), { recursive: true })
    fs.writeFileSync(path.join(读坏, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: agent-default-model\n  config:\n    model: deepseek-v4.1-flash-1017\n')
    expect(quotaPreview('dsh', { env: env(读坏) }).卡).toEqual({ 状态: '不查', 计费: '不知道' })
    // 测试模式下没指定它的目录：不读这台电脑上真的 ~/.dsh
    expect(quotaPreview('dsh', { env: { CREWDECK_TEST: '1', CREWDECK_BRAIN_DSH: FAKE_AGY } }).卡).toEqual({ 状态: '不查', 计费: '不知道' })
  })
})

describe('#84 Antigravity 窗口名、组名、1970', () => {
  it('后-05 四行认成组名 + 每周 / 5 小时，组内短的在前', () => {
    const ws = parseAgyUsage(四行)
    expect(ws.map((w) => w.名)).toEqual(中文窗口名)
    expect(ws.map((w) => w.剩)).toEqual([100, 100, 100, 100])
  })

  it('后-06 刷新时间 1970 的那组：没报刷新时间、显示 100%、算新数', () => {
    const ws = parseAgyUsage(四行)
    const last = ws.findLast((w) => /Claude/.test(w.名) && /5 小时/.test(w.名))!
    expect(last.刷新于).toBeUndefined()
    const shown = 显示窗口(last, NOW, '查的')
    expect(shown.剩).toBe('100')
    expect(shown.刷新).toBe('')
    const card: 有数卡 = { 状态: '有数', 来源: '查的', 时刻: NOW, 窗口: ws }
    expect(数都还新(card, NOW)).toBe(true)
  })

  it('后-05 存盘保留组名，重启读回来还分得清', () => {
    const dir = tmp('save')
    setQuotaDir(dir)
    写旧数('agy', { 状态: '有数', 来源: '查的', 时刻: NOW, 窗口: parseAgyUsage(四行) })
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'agy.json'), 'utf8')) as { 窗口: Array<{ 名: string }> }
    expect(saved.窗口.map((w) => w.名)).toEqual(中文窗口名)
    // 重开 Crewdeck：内存没了，磁盘还在
    setQuotaDir(tmp('other'))
    setQuotaDir(dir)
    expect(读旧数('agy')?.窗口.map((w) => w.名)).toEqual(中文窗口名)
  })

  it('意见 6：整串名字存不下时先退到周期名，别把组和周期一起丢掉', () => {
    const dir = tmp('long')
    setQuotaDir(dir)
    写旧数('agy', { 状态: '有数', 来源: '查的', 时刻: NOW, 窗口: [{ 名: `${'很长的组名'.repeat(8)} · 每周`, 剩: 40 }] })
    expect(读旧数('agy')?.窗口.map((w) => w.名)).toEqual(['每周'])
  })

  it('后-07 旧版存下的「每周」照读；怪名字、超长名字仍当坏数据', () => {
    const dir = tmp('bad')
    fs.writeFileSync(path.join(dir, 'agy.json'), JSON.stringify({ 时刻: NOW, 窗口: [{ 名: '每周', 剩: 62, 刷新于: NOW + 3600_000 }] }))
    setQuotaDir(dir)
    expect(读旧数('agy')?.窗口.map((w) => w.名)).toEqual(['每周'])
    for (const 名 of ['<script>', 'x'.repeat(41), 'a/b']) {
      fs.writeFileSync(path.join(dir, 'agy.json'), JSON.stringify({ 时刻: NOW, 窗口: [{ 名, 剩: 62 }] }))
      setQuotaDir(dir)
      expect(读旧数('agy'), 名).toBeUndefined()
    }
  })
})

/** 假的「你的 DeepSeek Harness 目录」里放一份桌面版配置：默认模型的供应商和它的 API 地址。 */
function 写DSH配置(provider?: string, baseURL?: string): string {
  const home = tmp(`dsh-${provider ?? 'none'}`)
  fs.mkdirSync(path.join(home, 'profiles', 'desktop'), { recursive: true })
  const lines = ['- id: llm-pi-ai', '  config:', '    providers:']
  if (provider) lines.push(`      ${provider}:`, ...(baseURL ? [`        baseURL: ${baseURL}`] : []))
  lines.push('- id: agent-default-model', '  name: "@deepseek-ai/dsh-agent-default-model"', '  config:')
  if (provider) lines.push(`    provider: ${provider}`, '    model: deepseek-v4.1-flash-1017')
  lines.push('')
  fs.writeFileSync(path.join(home, 'profiles', 'desktop', 'cordis.patch.yml'), lines.join('\n'))
  return home
}