import fs from 'node:fs'
import path from 'node:path'
import { redact } from '../conversation/redact'

// 往员工文件夹里写东西的唯一入口：路径必须还在这个员工文件夹里、不能经过链接，写之前打码。

function realInside(folder: string, target: string): boolean {
  const rel = path.relative(folder, target)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** 算出员工文件夹里一个相对路径的绝对位置；经过链接、跑出文件夹的一律拒绝。会建缺的上级目录。 */
export function safePath(folder: string, rel: string, opts: { makeParents?: boolean } = {}): string {
  const realFolder = fs.realpathSync(folder)
  const target = path.resolve(realFolder, rel)
  if (!realInside(realFolder, target)) throw new Error(`「${rel}」不在员工文件夹里`)
  // 逐级检查已经存在的部分不是链接
  const parts = path.relative(realFolder, target).split(path.sep)
  let cur = realFolder
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]!)
    let st: fs.Stats | undefined
    try {
      st = fs.lstatSync(cur)
    } catch {
      st = undefined
    }
    if (st?.isSymbolicLink()) throw new Error(`「${path.relative(realFolder, cur)}」是一个链接，为安全起见不写`)
    if (!st && i < parts.length - 1) {
      if (!opts.makeParents) throw new Error(`「${path.relative(realFolder, cur)}」不存在`)
      fs.mkdirSync(cur)
    }
  }
  return target
}

/**
 * 追加一段字；文件末尾不是换行的（上次半截写入），先补一个换行。
 * 默认写之前打码；`alreadyRedacted` 只给已经逐层打过码、再打会弄坏格式的调用方（对话记录的 JSON 行）。
 */
export function appendInside(folder: string, rel: string, text: string, opts: { alreadyRedacted?: boolean } = {}): void {
  const file = safePath(folder, rel, { makeParents: true })
  let prefix = ''
  try {
    const size = fs.statSync(file).size
    if (size > 0) {
      const fd = fs.openSync(file, 'r')
      const b = Buffer.alloc(1)
      fs.readSync(fd, b, 0, 1, size - 1)
      fs.closeSync(fd)
      if (b[0] !== 0x0a) prefix = '\n'
    }
  } catch {
    // 文件还不存在
  }
  fs.appendFileSync(file, prefix + (opts.alreadyRedacted ? text : redact(text)), { encoding: 'utf8' })
}

/** 新建一个文件，已存在就报错（不覆盖）。 */
export function createInside(folder: string, rel: string, text: string, opts?: { flush: boolean }): void {
  const file = safePath(folder, rel, { makeParents: true })
  fs.writeFileSync(file, redact(text), { encoding: 'utf8', flag: 'wx', flush: opts?.flush ?? false })
}

/** 读员工文件夹里的文字；是链接或不在文件夹里就报错。不存在返回 undefined。 */
export function readInside(folder: string, rel: string): string | undefined {
  const file = path.join(folder, rel)
  let st: fs.Stats
  try {
    st = fs.lstatSync(file)
  } catch {
    return undefined
  }
  if (st.isSymbolicLink()) throw new Error(`「${rel}」是一个链接，为安全起见不读`)
  safePath(folder, rel)
  return fs.readFileSync(file, 'utf8')
}
