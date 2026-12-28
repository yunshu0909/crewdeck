import { test } from '@playwright/test'

// 同一行循环生成的几项：只按行号选会一次选中好几项。
for (const look of ['light', 'dark']) test(`甲（${look}/std）`, async () => { if (look === 'dark') throw new Error('等不到') })
test.describe('分组', () => { test('组里的', async () => { throw new Error('等不到') }) })
test.skip('主动跳过的', async () => undefined)
