import fs from 'node:fs'
import { app, net } from 'electron'
import type { Live } from '../../shared/types'
import { connectivity } from '../connectivity'
import type { Notifier } from '../notify'
import type { Place } from '../paths'
import type { Relay } from '../relay'
import { watchTold } from '../routines/progress'
import { fetchDays, fetchQuote, parseDays, parseQuote } from './market'
import { Watcher } from './watcher'

type Handle = (channel: string, fn: (...args: unknown[]) => unknown) => void

/** 把盯盘接到主进程：员工名册、发话、通知、页面。测试模式只读 CREWDECK_WATCH_QUOTE 指的那份行情，不联网。 */
export function installWatch(o: {
  place: Place; relay: Relay; notifier: Notifier; now: () => Date; test: boolean
  employees: () => Array<{ id: string; dir: string }>
  gone: (id: string) => boolean
  push: (e: Live) => void
}): Watcher {
  const { relay, notifier } = o
  const get = (url: string, init: RequestInit) => net.fetch(url, init)
  const watcher = new Watcher({
    place: o.place, now: o.now, employees: o.employees,
    blocked: () => connectivity.blocked,
    quote: async (m, range, signal) => {
      if (!o.test) return fetchQuote(m, range, signal, get)
      const file = process.env.CREWDECK_WATCH_QUOTE
      if (!file) throw new Error('测试模式没给行情')
      return parseQuote(JSON.parse(fs.readFileSync(file, 'utf8')))
    },
    days: async (m, now, signal) => (o.test ? parseDays(JSON.parse(fs.readFileSync(`${process.env.CREWDECK_WATCH_QUOTE}.日线`, 'utf8')), now) : fetchDays(m, now, signal, get)),
    free: id => (o.gone(id) ? '删除中' : relay.status(id) !== '空闲' || relay.routineWaiting(id, true) ? '忙' : '空闲'),
    asking: id => relay.questionSeq(id) !== undefined,
    send: async (id, text, meta) => { await relay.send(id, text, undefined, meta) },
    told: (id, 时刻) => watchTold(o.place, id, 时刻),
    mark: (id, text) => relay.mark(id, text),
    pop: (id, title, body, seq) => notifier.watchHit(id, title, body, seq),
    changed: (id, 在盯) => o.push({ 员工: id, t: 'watch', 在盯 })
  })
  notifier.watchEnded = (id, 事, text, seq) => watcher.ended(id, 事, text, seq)
  app.on('will-quit', () => watcher.stop())
  return watcher
}

export function watchIpc(handle: Handle, watcher: Watcher): void {
  handle('crewdeck:watch', id => watcher.view(String(id)))
  handle('crewdeck:watch-set', (id, line, on) => watcher.set(String(id), line, on === true))
  handle('crewdeck:watch-delete', (id, line) => watcher.remove(String(id), line))
}
