import { defineConfig } from '@playwright/test'
import { claimRunTmp } from './tests/run-tmp'

// 这次测试的临时文件都放进自己的一个文件夹（跑完删掉），见 tests/run-tmp.ts；工作进程重读配置时照用同一个
claimRunTmp()

// 窗口测试：启动构建好的 Crewdeck（窗口不显示），每个测试用自己的临时数据目录。
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  timeout: 60000,
  reporter: [['list']],
  globalSetup: './tests/run-tmp-teardown.ts'
})
