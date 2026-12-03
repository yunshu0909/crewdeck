import { crewdeckRoot, stateRoot, type Place } from '../paths'
import { scanUsage, scanSummaryLine } from './scan'

// 扫库子进程入口：跑一轮、把摘要打到 stdout、马上退。父进程只看摘要和峰值内存。
const place: Place = { root: crewdeckRoot(), state: stateRoot() }

void (async () => {
  try {
    const result = await scanUsage({ place, now: () => new Date() })
    const line = scanSummaryLine(result) + '\n'
    // utilityProcess 的 stdout 不保证先于 exit 到达：把摘要也从 parentPort 发一份，主进程不用赌时序。
    const parentPort = (process as unknown as { parentPort?: { postMessage?: (message: unknown) => void } }).parentPort
    try {
      parentPort?.postMessage?.({ 类型: 'usage-scan-result', 结果: result })
    } catch {
      // 没有 parentPort（直接用 node 跑）就只靠 stdout
    }
    process.stdout.write(line, () => process.exit(0))
  } catch (error) {
    const line = `USAGE_SCAN_ERROR ${JSON.stringify({ 错误: (error as Error).message })}\n`
    const parentPort = (process as unknown as { parentPort?: { postMessage?: (message: unknown) => void } }).parentPort
    try {
      parentPort?.postMessage?.({ 类型: 'usage-scan-error', 错误: (error as Error).message })
    } catch {
      // 没有 parentPort 就只靠 stdout
    }
    process.stdout.write(line, () => process.exit(1))
  }
})()
