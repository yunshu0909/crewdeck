#!/usr/bin/env node
// 相关测试：Shipwright 把测试文件路径传进来，按后缀分给 vitest（单元）或 Playwright（窗口，先构建）。
import { spawnSync } from 'node:child_process'

const files = process.argv.slice(2)
const e2e = files.filter((f) => f.endsWith('.e2e.ts'))
const unit = files.filter((f) => !f.endsWith('.e2e.ts'))
const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit' }).status ?? 1
let code = 0
if (unit.length || !files.length) code ||= run('npx', ['vitest', 'run', ...unit])
if (e2e.length) {
  code ||= run('npx', ['electron-vite', 'build'])
  code ||= run('npx', ['playwright', 'test', ...e2e])
}
process.exit(code)
