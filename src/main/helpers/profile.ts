import type { HelperProfile } from '../../shared/types'
import { loggedOut } from '../brains/login-status'
import { conversationRecord } from '../conversation/target'
import { redact } from '../conversation/redact'
import type { Place } from '../paths'
import { parsePick } from '../provider/guard'
import type { ModelCatalog } from '../tasks/models'
import { observeRoster } from './history'
import { readRoster } from './roster'

export { profileContext } from '../profile-context'

function when(time: Date, now: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  if (time.toDateString() !== now.toDateString()) return pad(time.getMonth() + 1) + '-' + pad(time.getDate())
  if (Math.abs(now.getTime() - time.getTime()) < 60000) return '刚刚'
  return '今天 ' + pad(time.getHours()) + ':' + pad(time.getMinutes())
}

export function profileHelpers(place: Place, id: string, now: Date, catalog: ModelCatalog, scrub: (id: string, text: string) => string): HelperProfile {
  const rec = conversationRecord(place, id)
  const dir = rec.clone?.ownerDir ?? rec.dir
  const owner = rec.clone?.ownerId ?? id
  const roster = readRoster(dir, text => scrub(owner, text))
  if (roster.error) return { 名单: [], 问题: roster.error }
  const { rows, changedAt } = observeRoster(place.state, dir, roster)
  const result: HelperProfile = { 名单: rows }
  if (roster.modified === undefined) return result
  const age = now.getTime() - (changedAt ?? roster.modified)
  const stamp = when(new Date(roster.modified), now)
  result.改过 = (rec.config?.名字 || owner) + ' ' + stamp + (stamp === '刚刚' ? '改过' : ' 改过')
  for (const row of rows) {
    if (age < 0 || age >= 30 * 60000) delete row.刚改
    if (!row.大脑) continue
    const label = catalog.get(row.大脑)?.find(m => m.id === row.模型)?.名字
    if (label) row.模型名 = redact(label)
    else if (row.大脑 === 'agy' && row.模型?.startsWith('gemini-')) {
      row.模型名 = row.模型.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
    }
    const thirdParty = row.大脑 === 'claude' && parsePick(row.模型)
    if (!thirdParty && loggedOut(row.大脑)) row.没登录 = true
  }
  return result
}
