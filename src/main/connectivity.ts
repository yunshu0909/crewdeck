import type { BrainId } from '../shared/types'

export const RESUME_PROMPT = '刚才网络断了，现在恢复了，接着把刚才的事做完；已经做过的先核对别重复做'
export const WAKING = '电脑刚醒，正在检查网络'
export const WAIT_START = '断网了，联网后开工'
export const WAIT_RUNNING = '网络断了，等网络恢复'
export const RESUMING = '网络恢复了，接着做'
const STABLE = 5000

// 只认接头的失败原因，不扫描模型回复、命令输出，也不把限额、登录失败或普通超时算掉线。
export const connectionError = (raw: string) =>
  /\b(?:ECONNRESET|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|connection (?:dropped|failed|error)|error sending request|transport failed|fetch failed|network is unreachable)\b/i.test(raw) ||
  /\bDeepSeek Messages stream ended before message_stop\b/i.test(raw) ||
  /(?:^|:)\s*terminated\s*$/i.test(raw)

/** 整个应用只看同一份系统状态。离线、睡眠、醒后确认和防抖是一个连续的暂停区间。 */
export class Connectivity {
  private paused?: number
  private excluded = 0
  private stableFrom?: number
  private asleep = false
  private wokeAt?: number
  private last?: BrainId
  private restoredAt?: number

  constructor(private online = () => true, private now = () => Date.now(), private changed = () => {}) {}

  get blocked() { return this.paused !== undefined }
  get waking() { return this.wokeAt !== undefined }

  activeTime(now: number) {
    return (this.paused ?? now) - this.excluded
  }

  tray(waiting: boolean, continued = false) {
    if (this.waking) return WAKING
    if (this.blocked) return waiting ? WAIT_START : WAIT_RUNNING
    if (continued && this.restoredAt !== undefined && this.now() - this.restoredAt < STABLE) return RESUMING
    return undefined
  }

  private pause() {
    this.stableFrom = undefined
    this.last = undefined
    if (this.blocked) return
    this.paused = this.now()
    this.changed()
  }

  suspend() {
    this.asleep = true
    this.pause()
  }

  resume() {
    this.asleep = false
    this.wokeAt = this.now()
    this.pause()
    this.changed()
    this.check()
  }

  check() {
    if (this.asleep) return
    const now = this.now()
    if (!this.online()) {
      this.pause()
      if (this.wokeAt !== undefined && now - this.wokeAt >= STABLE) {
        this.wokeAt = undefined
        this.changed()
      }
      return
    }
    if (this.paused === undefined) return
    this.stableFrom ??= now
    if (now - this.stableFrom < STABLE) return
    this.excluded += Math.max(0, now - this.paused)
    this.paused = this.stableFrom = this.wokeAt = undefined
    this.restoredAt = now
    this.changed()
  }

  success() { this.last = undefined }

  failed(brain: BrainId, reason: string): boolean {
    const previous = this.last
    this.last = undefined
    if (!connectionError(reason)) return false
    if (this.blocked || !this.online() || (previous && previous !== brain)) {
      this.pause()
      return true
    }
    this.last = brain
    return false
  }
}

export let connectivity = new Connectivity()

/** 读取 Electron 缓存的系统联网状态。窗口关着也能观察变化，不发网络请求。 */
export function watchConnectivity(online: () => boolean, power: Electron.PowerMonitor, test: boolean, changed: () => void) {
  const sample = () => test ? process.env.CREWDECK_TEST_OFFLINE !== '1' : online()
  connectivity = new Connectivity(sample, Date.now, changed)
  const check = () => connectivity.check()
  if (test) Object.assign(globalThis, { __crewdeckCheckNetwork: check })
  power.on('suspend', () => connectivity.suspend())
  power.on('resume', () => connectivity.resume())
  check()
  setInterval(check, 500).unref()
}
