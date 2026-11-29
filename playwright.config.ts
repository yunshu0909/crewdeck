import { defineConfig } from '@playwright/test'

// 窗口测试：启动构建好的 Crewdeck（窗口不显示），每个测试用自己的临时数据目录。
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  timeout: 60000,
  reporter: [['list']]
})
