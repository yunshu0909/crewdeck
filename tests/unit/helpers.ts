import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 每个测试一个临时数据根，绝不碰真的 ~/Documents/Crewdeck。 */
export function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-test-'))
}

/** 数据根和状态目录各一个临时目录。 */
export function tempPlace(): { root: string; state: string } {
  return { root: tempRoot(), state: tempRoot() }
}

export function writeEmployee(
  root: string,
  folder: string,
  config: Record<string, unknown> | string,
  whoami = '我是测试员工。'
): string {
  const dir = path.join(root, '员工', folder)
  fs.mkdirSync(path.join(dir, '记忆'), { recursive: true })
  fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, '员工.json'),
    typeof config === 'string' ? config : JSON.stringify(config, null, 2)
  )
  fs.writeFileSync(path.join(dir, '我是谁.md'), whoami)
  return dir
}

export const goodConfig = (over: Record<string, unknown> = {}) => ({
  格式: 1,
  名字: '演练员工',
  头衔: '试做一件小事',
  主脑: 'codex',
  能换成: ['dsh'],
  权限档: '原样',
  工作目录: '~/演练项目',
  ...over
})

export const REPO = fileURLToPath(new URL('../..', import.meta.url))
