import { crewdeckRoot, stateRoot, type Place } from '../paths'
import { cloneEvidenceArray, evidenceFileList } from '../clones/store'

// 用量页证据子进程：一次同步读完所有分身会话证据，把完整数组交给父进程后退出。
// 主进程只在收到完整结果后才回 IPC，窗口事件循环不被逐份解析占住。
const place: Place = { root: crewdeckRoot(), state: stateRoot() }

try {
  const 文件 = evidenceFileList(place)
  const 名单 = cloneEvidenceArray(place)
  const parentPort = (process as unknown as { parentPort?: { postMessage?: (message: unknown) => void } }).parentPort
  try {
    parentPort?.postMessage?.({ 类型: 'usage-evidence', 名单, 文件 })
  } catch {
    // 没有 parentPort（直接用 node 跑）就靠 stdout
  }
  process.stdout.write(`USAGE_EVIDENCE_RESULT ${JSON.stringify({ 数量: 名单.length })}\n`, () => process.exit(0))
} catch (error) {
  const message = (error as Error).message
  const parentPort = (process as unknown as { parentPort?: { postMessage?: (message: unknown) => void } }).parentPort
  try { parentPort?.postMessage?.({ 类型: 'usage-evidence-error', 错误: message }) } catch { /* 只靠 stdout */ }
  process.stdout.write(`USAGE_EVIDENCE_ERROR ${JSON.stringify({ 错误: message })}\n`, () => process.exit(1))
}
