import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 单元测试一律用临时家目录：不碰你电脑上的真实文件（Codex 设置、全局技能、DeepSeek 凭据都只在这里找）
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-home-'))
process.env.HOME = home
process.env.CODEX_HOME = path.join(home, '.codex')

// #118 R6：查版本和登录在这次运行里记 10 分钟（模块级）；每个测试从没记过开始，别让上一个测试的登录状态串过来。
const { beforeEach } = await import('vitest')
const { forgetLogin } = await import('../../src/main/brains/wait')
beforeEach(() => forgetLogin())
