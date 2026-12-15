import { connectivity } from '../connectivity'
import type { CommandProgress, CommandStatus, TrayRecord, TrayTask } from '../../shared/types'
import { commandResult, took } from '../../shared/command'

export interface CommandRecord extends CommandProgress {
  等联网?: true
  类型: '命令'
  编号: number
  标题: string
  命令: string
  目录: string
  日志路径: string
  状态: CommandStatus
  开始: string
  结束?: string
  /** 在跑期间保留。收尾前补记组员，组长先退再崩溃也能核对。 */
  进程组?: number
  组长启动?: string
  组员?: Array<{ pid: number; started: string }>
  记录: TrayRecord[]
  /** 只保留到员工正常收下这一轮。 */
  待递话?: string
  已记?: boolean
  交代于?: string
}

const natural = (n: number) => Number.isSafeInteger(n) && n >= 0

export function validCommand(x: CommandRecord): boolean {
  return x?.类型 === '命令' && natural(x.编号) && x.编号 > 0 &&
    ['在跑', '跑完', '没过', '没跑起来', '被打断', '停掉'].includes(x.状态) &&
    [x.标题, x.种类, x.命令, x.目录, x.开始, x.日志路径].every(s => typeof s === 'string' && s.length > 0) &&
    (x.进程组 === undefined || (natural(x.进程组) && x.进程组 > 1 && x.进程组 <= 0x7fffffff &&
      typeof x.组长启动 === 'string' && !!x.组长启动)) &&
    (x.组员 === undefined || (Array.isArray(x.组员) && x.组员.every(p => natural(p?.pid) && p.pid > 1 && typeof p.started === 'string' && !!p.started))) &&
    x.目录.startsWith('/') && natural(x.已过) && natural(x.没过) && (x.总数 === undefined || natural(x.总数)) &&
    (x.退出码 === undefined || Number.isSafeInteger(x.退出码)) &&
    [x.待递话, x.最后一行, x.原因, x.详情, x.结束, x.交代于].every(s => s === undefined || typeof s === 'string') &&
    Array.isArray(x.失败项) && x.失败项.every(s => typeof s === 'string') &&
    Array.isArray(x.记录) && x.记录.every(r => typeof r?.时间 === 'string' && typeof r.一句 === 'string')
}

function commandTime(row: CommandRecord) {
  return took(row.开始, row.结束, Date.now())
}

export function commandNote(row: CommandRecord, name: string) {
  const time = commandTime(row)
  const result = commandResult(row.状态, row, time)
  const stopped = row.状态 === '被打断' || row.状态 === '停掉'
  const failedStart = row.状态 === '没跑起来'
  const 主句 = stopped ? (row.状态 === '停掉' ? '你停掉了' : 'Crewdeck 重启打断了') + row.种类
    : failedStart ? `没跑起来：${result}` : `${row.种类}跑完：${result}`
  const 后文 = stopped ? `（${result}）· 已告诉${name}`
    : failedStart ? ` · 已告诉${name}` : ` · ${time} · 已叫${name}接着干`
  return { 主句, 后文, 失败: failedStart || row.状态 === '没过' }
}

/** 最终状态、记录和待递话一起存，重开只补递话。 */
export function finishCommand(row: CommandRecord, status: Exclude<CommandStatus, '在跑'>, tail: string[] = []) {
  delete row.等联网
  delete row.进程组
  delete row.组长启动
  delete row.组员
  row.结束 = new Date().toISOString()
  row.状态 = status
  const time = commandTime(row)
  const result = commandResult(status, row, time)
  const title = `你交的命令『${row.种类} · ${row.标题}』`
  let 一句: string
  if (status === '被打断' || status === '停掉') {
    一句 = (status === '停掉' ? '你停掉了' : '被 Crewdeck 重启打断') + `（${result}）`
    row.待递话 = status === '停掉'
      ? `老板停掉了『${row.种类}』，先别重跑，等老板说`
      : `${title}被重启打断（${result}），要不要重跑你定`
  } else {
    一句 = (status === '没跑起来' ? '没跑起来：' : '跑完：') + result
    const detail = status === '没跑起来' ? row.详情 : status === '没过' ? row.失败项.join('\n') : ''
    row.待递话 = `${title}${一句}${detail ? '（' + detail + '）' : ''}，用时 ${time}，日志 ${row.日志路径}，最后 30 行：\n${tail.join('\n')}。接着干。`
  }
  if (status === '没跑起来') row.记录 = []
  row.记录.push({ 时间: row.结束, 一句 })
}

/** 显式挑选展示字段，原始命令和内部轮资料不送进窗口。 */
export function commandTray(row: CommandRecord): TrayTask {
  const { 编号, 标题, 状态, 开始, 结束, 记录, 种类, 已过, 没过, 总数, 失败项, 最后一行, 原因, 详情, 退出码 } = row
  return {
    网络提示: 状态 === '在跑' ? connectivity.tray(!!row.等联网) : undefined,
    编号, 标题, 状态, 开始, 结束, 记录, 大脑: '', 进度: '',
    命令: { 种类, 已过, 没过, 总数, 失败项, 最后一行, 原因, 详情, 退出码 }
  }
}
