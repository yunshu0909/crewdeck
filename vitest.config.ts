import { defineConfig } from 'vitest/config'
import { claimRunTmp } from './tests/run-tmp'

// 这次测试的临时文件都放进自己的一个文件夹（跑完删掉），见 tests/run-tmp.ts
claimRunTmp()

export default defineConfig({
  test: {
    setupFiles: ['tests/unit/setup.ts'],
    globalSetup: ['tests/run-tmp-teardown.ts'],
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    // 别把整台电脑占满：默认按 CPU 核数开（10 核开 9 路），几个会话同时跑整套时电脑会卡死。最多 4 路，可用 VITEST_MAX_THREADS 调。
    maxWorkers: Number(process.env.VITEST_MAX_THREADS) || 4
  }
})
