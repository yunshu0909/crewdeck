import type { BrainId } from '../../shared/types'
import type { ApiKeys } from '../api-keys/store'
import { employeeIdentity } from '../brains/current'
import { isClone } from '../clones/store'
import type { Place } from '../paths'
import { assertUsable } from '../service'
import { receiptsDir, withReceipts } from '../usage/receipts'
import { envFor } from './extras'
import type { EmployeeRecord } from './store'

/** 大脑和员工提交的命令共用同一份经过核对的启动环境。 */
export function employeeEnvironment(place: Place, keys: ApiKeys, employee: string, b: BrainId, reviewed?: EmployeeRecord, daily = false) {
  // 员工.json 给这个大脑写的环境变量（只收路径，比如换成 Codex 时用另一套 Shipwright 设置）；你过目过才生效
  let env: NodeJS.ProcessEnv = process.env
  let receipts: string | undefined
  let ownDirs: string[] = []
  try {
    const rec = assertUsable(place, employee, reviewed)
    if (rec.config) env = envFor(rec.config, b, process.env)
    if (daily) return { env: withReceipts(env, undefined), ownDirs }
    // 分身的审核员回执记在分身自己的身份下；读的时候再并回本人。
    receipts = receiptsDir(place, employeeIdentity(rec.dir))
    ownDirs = [...new Set([rec.dir, ...(rec.clone?.ownerDir ? [rec.clone.ownerDir] : [])])]
  } catch (err) {
    if (daily || isClone(employee)) throw err
    env = process.env
  }
  // 用量回执目录（#54）：员工另起的审核员靠它记到这位员工名下；外面继承来的同名变量一律不带
  env = { ...withReceipts(env, receipts), ...keys.environment() }
  return { env, ownDirs }
}
