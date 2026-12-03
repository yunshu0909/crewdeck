import v8 from 'node:v8'
import vm from 'node:vm'

let collector: (() => void) | null | undefined

/**
 * 扫库子进程里手工回收一次。
 * Node 的 zstd 每解一帧都要建一个解压上下文，2 千多帧的日志会攒下上百 MB 可回收垃圾；
 * 子进程只干这一轮活，扫的时候顺手收一下，峰值就不会被垃圾顶到 200 MB 以上。
 */
export function collectGarbage(): void {
  if (collector === undefined) {
    try {
      v8.setFlagsFromString('--expose-gc')
      const got = vm.runInNewContext('gc') as unknown
      collector = typeof got === 'function' ? got as () => void : null
    } catch {
      collector = null
    }
  }
  collector?.()
}
