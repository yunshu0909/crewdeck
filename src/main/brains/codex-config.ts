import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { realOr } from '../employees/work-dir'

/** 你的 Codex 设置（全局的和这个工作目录往上每一级项目里的）各是什么时候改的：改了，下一句按新设置重起。 */
export function codexConfigStamps(work: string | undefined): number[] {
  const files = [path.join(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'), 'config.toml')]
  for (const from of work ? [work, realOr(work)] : [])
    for (let d = from; d && d !== path.dirname(d); d = path.dirname(d)) files.push(path.join(d, '.codex', 'config.toml'))
  return files.map((file) => {
    try {
      return fs.statSync(file).mtimeMs
    } catch {
      return 0
    }
  })
}
