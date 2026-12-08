import fs from 'node:fs'
import path from 'node:path'

/** 托盘能打开的那个：普通 .html 文件；符号链接按它指向的真文件算（查看窗口只认普通文件）。 */
export function viewablePage(p: string): string | undefined {
  if (!path.isAbsolute(p) || !/\.html$/i.test(p)) return undefined
  const usable = (x: string) => {
    try {
      const st = fs.lstatSync(x)
      return st.isFile() && !st.isSymbolicLink()
    } catch {
      return false
    }
  }
  if (usable(p)) return p
  try {
    const real = fs.realpathSync(p)
    // 软链接指向的真文件也要是普通 .html：`.html` 链接到 .htm 上照样不给按钮
    return usable(real) && /\.html$/i.test(real) ? real : undefined
  } catch {
    return undefined
  }
}