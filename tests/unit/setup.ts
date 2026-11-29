import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 单元测试一律用临时家目录：不碰你电脑上的真实文件（Codex 设置、全局技能、DeepSeek 凭据都只在这里找）
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-home-'))
process.env.HOME = home
process.env.CODEX_HOME = path.join(home, '.codex')
