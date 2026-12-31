import { crewdeckRoot, stateRoot } from '../paths'
import type { StaffReply, StaffRequest } from './page-ipc'
import { StaffCounter } from './staff'

// 「员工」页开着时才有的只读进程：数几十兆对话不占主进程。关掉、切走就结束。
const counter = new StaffCounter({ root: crewdeckRoot(), state: stateRoot() })
const port = process.parentPort

port?.on('message', ({ data }: { data: StaffRequest }) => {
  let reply: StaffReply
  try {
    reply = { id: data.id, 情况: counter.read(new Date(data.现在)) }
  } catch (error) {
    reply = { id: data.id, error: (error as Error).message }
  }
  port.postMessage(reply)
})
