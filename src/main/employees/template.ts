import { blankPage } from '../../shared/long-page'
import { createInside } from './writer'
import fs from 'node:fs'
import path from 'node:path'
import { isSafeId, rootDirs, type Place } from '../paths'
import { clearSession } from '../brains/sessions'
import { acceptGuard } from './guard'

/**
 * 照模板建员工。模板文件夹里：`员工/` 是员工文件夹本身，`演练项目/`（可选）拷到数据根下。
 * 同名员工已经有了就报错，不覆盖；数据根下已有同名项目，就另起一个「演练项目-2」这样的副本，不复用你已有的。
 * 先在临时位置备好员工，项目也拷好、工作目录改好，最后一步改名到位；中途失败把这次建的收掉。
 */
export function createFromTemplate(place: Place, templateDir: string, folder: string): string {
  if (!isSafeId(folder)) throw new Error('员工文件夹名不对')
  const src = path.join(templateDir, '员工')
  if (!fs.existsSync(src)) throw new Error('模板缺「员工」文件夹')
  const base = rootDirs(place.root).employees
  fs.mkdirSync(base, { recursive: true })
  const target = path.join(base, folder)
  if (exists(target)) throw new Error(`已经有一个叫「${folder}」的员工了`)
  const staging = path.join(base, `.建员工-${process.pid}-${Date.now()}`)
  let projectMade: string | undefined
  try {
    fs.cpSync(src, staging, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true })
    const project = path.join(templateDir, '演练项目')
    if (fs.existsSync(project)) {
      let name = '演练项目'
      for (let i = 2; exists(path.join(place.root, name)); i++) name = `演练项目-${i}`
      projectMade = path.join(place.root, name)
      fs.cpSync(project, projectMade, { recursive: true, errorOnExist: true, force: false })
      const cfgFile = path.join(staging, '员工.json')
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')) as Record<string, unknown>
      cfg.工作目录 = `{根}/${name}`
      fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n')
    }
    createInside(staging, '记忆/长期要记的.md', blankPage)
    fs.renameSync(staging, target)
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true })
    if (projectMade) fs.rmSync(projectMade, { recursive: true, force: true })
    throw err
  }
  try {
    clearSession(place.state, target)
    acceptGuard(place, folder)
  } catch (err) {
    fs.rmSync(target, { recursive: true, force: true })
    if (projectMade) fs.rmSync(projectMade, { recursive: true, force: true })
    throw err
  }
  return folder
}

function exists(p: string): boolean {
  try {
    fs.lstatSync(p)
    return true
  } catch {
    return false
  }
}
