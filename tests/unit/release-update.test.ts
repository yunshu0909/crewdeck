import fs from 'node:fs'
import { expect, test, vi } from 'vitest'
import { createReleaseCheck } from '../../src/main/release-update'
import { 时刻文案, 到北京明天 } from '../../src/shared/quota'

test('启动、关于和点击共用一个匿名查询，数字版本比较不按字母排序', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    tag_name: 'v0.10.0', html_url: 'https://example.com/other'
  }))
  const check = createReleaseCheck('0.9.99', request)
  expect(await Promise.all([check(), check()])).toEqual(Array(2).fill({
    version: '0.10.0',
    page: 'https://github.com/yunshu0909/crewdeck/releases/tag/v0.10.0'
  }))
  await check()
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith(
    'https://api.github.com/repos/yunshu0909/crewdeck/releases/latest',
    expect.objectContaining({ credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal) })
  )
})

test.each([
  { tag_name: 'v0.9.20' },
  { tag_name: '0.9.19' },
  { tag_name: 'v0.9.21-rc.1' },
  { tag_name: 'v0.9.21', prerelease: true },
  { tag_name: 'v0.9.21', draft: true },
  { tag_name: 'v0.9.21/extra' }
])('当前版本、预览版或草稿保持安静（已是最新）：%j', async (payload) => {
  const check = createReleaseCheck('0.9.20', async () => Response.json(payload))
  await expect(check()).resolves.toBeUndefined()
})

test('超时或响应无法解析时仍可使用 Crewdeck，记成没连上', async () => {
  const timeout = createReleaseCheck('0.9.20', async () => { throw new DOMException('timed out', 'TimeoutError') })
  const malformed = createReleaseCheck('0.9.20', async () => new Response('bad JSON'))
  await expect(timeout()).resolves.toEqual({ failure: 'offline' })
  await expect(malformed()).resolves.toEqual({ failure: 'offline' })
})

test('主动刷新读取新的 Release，并且多个入口同时刷新只请求一次', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ tag_name: 'v0.9.23' }))
    .mockResolvedValueOnce(Response.json({ tag_name: 'v0.9.24' }))
  const check = createReleaseCheck('0.9.22', request)
  expect(await check()).toMatchObject({ version: '0.9.23' })
  const both = await Promise.all([check(true), check(true)])
  expect(both).toEqual(Array(2).fill({ version: '0.9.24', page: 'https://github.com/yunshu0909/crewdeck/releases/tag/v0.9.24' }))
  expect(await check()).toEqual(both[0])
  expect(request).toHaveBeenCalledTimes(2)
})

test('查新版 10 秒超时、不带登录信息、不跟随跳转、不读缓存', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ tag_name: 'v0.9.20' }))
  await createReleaseCheck('0.9.20', request)()
  expect(timeout).toHaveBeenCalledWith(10_000)
  expect(request.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' })
  timeout.mockRestore()
})

test.each([
  ['超时', async () => { throw new DOMException('timed out', 'TimeoutError') }, { failure: 'offline' }],
  ['连不上代理', async () => { throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED') }, { failure: 'offline' }],
  ['GitHub 出错', async () => new Response(null, { status: 502 }), { failure: 'offline' }],
  ['回的东西读不懂', async () => new Response('bad JSON'), { failure: 'offline' }],
  ['限流 403', async () => new Response(null, { status: 403 }), { failure: 'limited' }],
  ['限流 429', async () => new Response(null, { status: 429 }), { failure: 'limited' }],
  ['没有 Release', async () => new Response(null, { status: 404 }), undefined],
  ['200 但正文是 null', async () => Response.json(null), { failure: 'offline' }],
  ['200 但是空对象', async () => Response.json({}), { failure: 'offline' }],
  ['200 但只有 message', async () => Response.json({ message: 'Not Found' }), { failure: 'offline' }],
  ['200 但 tag_name 不是字符串', async () => Response.json({ tag_name: 32 }), { failure: 'offline' }],
  ['同版', async () => Response.json({ tag_name: 'v0.9.20' }), undefined]
] as const)('查新版结果分清：%s', async (_name, request, expected) => {
  await expect(createReleaseCheck('0.9.20', request)()).resolves.toEqual(expected)
})

test('查新版和下载都不再用 Node 自带的网络，入口交给 Electron net（走系统代理）', () => {
  const read = (file: string) => fs.readFileSync(new URL(`../../src/main/${file}`, import.meta.url), 'utf8')
  for (const file of ['release-update.ts', 'release-download.ts', 'mac-app-update.ts']) {
    const source = read(file)
    expect(source, file).not.toMatch(/'(node:)?https?'|\bfetch\b/)
  }
  const setup = read('release-setup.ts')
  expect(setup).toMatch(/net\.fetch/)
  expect(setup).toMatch(/net\.request\(/)
  expect(read('index.ts')).not.toMatch(/createReleaseCheck\(|createMacInstaller\(/)
})

test('查过的时刻照额度页写法：当天只写钟点，跨天写 月/日 钟点（北京时间）', () => {
  const at = Date.parse('2026-12-16T10:05:00+08:00')
  expect(时刻文案(at, Date.parse('2026-12-16T23:59:00+08:00'))).toBe('10:05')
  expect(时刻文案(Date.parse('2026-12-15T22:10:00+08:00'), at)).toBe('12/15 22:10')
  expect(时刻文案(Date.parse('2026-01-02T08:03:00+08:00'), at)).toBe('1/2 08:03')
})

test('离北京时间下一个零点还有多久（关于页停在那里过夜时换上日期）', () => {
  expect(到北京明天(Date.parse('2026-12-16T23:59:00+08:00'))).toBe(60_000)
  expect(到北京明天(Date.parse('2026-12-17T00:00:00+08:00'))).toBe(24 * 60 * 60_000)
  expect(到北京明天(Date.parse('2026-12-16T10:05:30+08:00'))).toBe((13 * 60 + 54) * 60_000 + 30_000)
})
