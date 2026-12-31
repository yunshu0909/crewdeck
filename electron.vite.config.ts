import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'electron-vite'

// 三块各自构建：主进程（管文件和命令行）、预载（只开几个口给页面）、页面。
// 扫库单独一个入口：打包后 out/main/usageScan.js 要在，父进程扫库时 fork 它。
export default defineConfig({
  main: {
    plugins: [{
      name: 'crewdeck-keychain',
      writeBundle() {
        if (process.platform !== 'darwin') return
        execFileSync('/usr/bin/clang', ['-fobjc-arc', '-framework', 'Foundation', '-framework', 'Security',
          'src/main/native/api-keys.m', '-o', 'out/main/crewdeck-keychain'])
      }
    }],
    build: {
      rollupOptions: {
        input: { index: 'src/main/index.ts', usageScan: 'src/main/usage/scan-process.ts', usagePage: 'src/main/usage/page-process.ts',
          staffPage: 'src/main/usage/staff-process.ts' }
      }
    }
  },
  preload: {
    // 窗口开了沙箱，预载脚本只能是 CommonJS。
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    // 设置是单独的页面入口：打包后 out/renderer/settings.html 要在
    build: {
      rollupOptions: {
        input: {
          index: fileURLToPath(new URL('./src/renderer/index.html', import.meta.url)),
          settings: fileURLToPath(new URL('./src/renderer/settings.html', import.meta.url))
        }
      }
    }
  }
})
