import { expect, test, vi } from 'vitest'
import { createReleaseCheck } from '../../src/main/release-update'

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
  { tag_name: 'v0.9.21/extra' },
  null
])('当前版本或无效发布数据保持安静：%j', async (payload) => {
  const check = createReleaseCheck('0.9.20', async () => Response.json(payload))
  await expect(check()).resolves.toBeUndefined()
})

test('超时或响应无法解析时仍可使用 Crewdeck', async () => {
  const timeout = createReleaseCheck('0.9.20', async () => { throw new DOMException('timed out', 'TimeoutError') })
  const malformed = createReleaseCheck('0.9.20', async () => new Response('bad JSON'))
  await expect(timeout()).resolves.toBeUndefined()
  await expect(malformed()).resolves.toBeUndefined()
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
