import fs from 'node:fs'
import path from 'node:path'
import type { ProfileContext } from '../shared/types'
import { renderInstructions } from './brains/instructions'
import { userOnlyFiles } from './employees/guard'
import { peekRosterForTurn } from './helpers/history'
import { peekReports } from './memory/daily-files'
import { peekOpeningMemory } from './memory/long-page'
import { redact } from './conversation/redact'
import { resolveWorkDir } from './paths'
import type { Place } from './paths'
import type { Relay } from './relay'
import { assertUsable } from './service'

/** 记下的每一行连同它实际带的换行；标题和空行归说明那一半，内容再多说明也不涨。打码后再数，和「块」里的字数同一口径。 */
const keptSize = (page: string) => redact(page).split(/(?<=\n)/)
  .filter(line => line.trim() && !/^#{1,6}\s/.test(line.trim())).reduce((sum, line) => sum + line.length, 0)

const errText = (e: unknown) => String((e as Error)?.message ?? e)

/** 资料面板「上下文」页的字数：和发话时同一份开场说明（relay.opening），帮手名单照每轮另附的原样算。 */
export function profileContext(place: Place, relay: Relay, id: string): ProfileContext {
  let rec: ReturnType<typeof assertUsable>
  try { rec = assertUsable(place, id) } catch (e) { return { 读不到: errText(e), 另附: 0, 方法: [] } }
  const ownerDir = rec.clone?.ownerDir ?? rec.dir
  const owner = rec.clone?.ownerId ?? id
  const 方法 = userOnlyFiles(ownerDir).filter(f => f.startsWith('方法/')).map(f => {
    let 字: number | undefined
    try {
      const file = path.join(ownerDir, f)
      // 只读一眼，太大的不读（不拖住主进程）
      if (fs.statSync(file).size <= 1024 * 1024) 字 = fs.readFileSync(file, 'utf8').length
    } catch { /* 读不出显示读不到 */ }
    return { 文件: f.slice('方法/'.length), 字 }
  })
  let 另附 = 0, 名单: number | undefined
  try { ({ 另附, 名单 } = peekRosterForTurn(place.state, ownerDir, text => relay.scrubFor(owner, relay.scrubFor(id, text, '原话'), '原话'))) } catch { /* 名单读不出照不附 */ }
  const memory = peekOpeningMemory(ownerDir, place.state)
  if ('读不到' in memory) return { 读不到: memory.读不到, 另附, 方法 }
  let 日报: string
  try { 日报 = peekReports(place, ownerDir) } catch { return { 读不到: '日报读不出来，请检查员工文件夹。', 另附, 方法 } }
  const work = resolveWorkDir(rec.config!.工作目录, place.root)
  if (!work) return { 读不到: '工作目录写法不对', 另附, 方法 }
  try {
    const { sections } = relay.opening(id, rec, work, undefined, { memory, 日报 })
    // 送给大脑前整份会打码：各节也照打码后的长度算，加起来和真正发出去的一样
    const 块 = sections.map(s => ({ 名: s.名, 字: redact(s.文).length }))
    const 换行 = Math.max(0, sections.length - 1) * 2
    return { 开场: { 总: redact(renderInstructions(sections)).length, 块, 换行 }, 另附, 名单, 方法, 长期页已记: memory.长期页 === undefined ? undefined : keptSize(memory.长期页), 旧记忆条数: memory.记忆.length }
  } catch (e) {
    return { 读不到: errText(e), 另附, 方法 }
  }
}
