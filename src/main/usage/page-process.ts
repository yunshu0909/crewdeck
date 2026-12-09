import { crewdeckRoot, stateRoot, type Place } from '../paths'
import { evidenceVersion } from '../clones/store'
import { readUsagePage } from './view'
import type { PageRequest, PageReply } from './page-reader'

const place: Place = { root: crewdeckRoot(), state: stateRoot() }
const port = process.parentPort

// 每个请求串行读完，复用本进程的证据文件缓存，只把小的页面结果交回主进程。
port?.on('message', ({ data }: { data: PageRequest }) => {
  let reply: PageReply
  try {
    const version = evidenceVersion(place)
    const page = readUsagePage(place, data.query, { now: new Date(), 名册: data.roster })
    reply = { id: data.id, page, version }
  } catch (error) {
    reply = { id: data.id, error: (error as Error).message }
  }
  port.postMessage(reply)
})
