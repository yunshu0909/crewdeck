import { defineConfig } from 'electron-vite'

// 三块各自构建：主进程（管文件和命令行）、预载（只开几个口给页面）、页面。
export default defineConfig({
  main: {},
  preload: {
    // 窗口开了沙箱，预载脚本只能是 CommonJS。
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {}
})
