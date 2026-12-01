import fs from 'node:fs'
import path from 'node:path'

// ZCode 下线后清掉 Crewdeck 状态目录下它留下的那一份。只认 state/zcode 这一条；是链接就只摘链接，绝不跟进去。
// 用户家目录的 ~/.zcode 一个字节都不碰。

export function dropZCodeState(state: string): boolean {
  const dir = path.join(state, 'zcode')
  let st: fs.Stats
  try {
    st = fs.lstatSync(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
  if (st.isSymbolicLink()) fs.unlinkSync(dir) // 摘链接本身，不顺着进去删目标
  else if (st.isDirectory() || st.isFile()) fs.rmSync(dir, { recursive: true, force: true })
  else return false
  return true
}