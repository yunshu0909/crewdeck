import type { Readable } from 'node:stream'

// readline 在出现换行之前会一直拼字符串，超出 V8 上限时异常会直接从管道的 data 回调冒出。
export const MAX_LINE_BYTES = 32 * 1024 * 1024

interface LineOptions {
  maxBytes?: number
  /** 刚超过上限就通知一次，不等行尾。丢弃到下一个换行，绝不把尾巴当新消息。 */
  onTooLong: () => void
}

/** 输入由流的 UTF-8 解码器处理跨块字符。只计算新片段，避免每次都扫描前面已收的内容。 */
function splitLines(onLine: (line: string) => void, { maxBytes = MAX_LINE_BYTES, onTooLong }: LineOptions) {
  let line = ''
  let bytes = 0
  let dropping = false
  let afterCR = false
  let stopped = false

  function append(piece: string) {
    if (dropping) return
    bytes += Buffer.byteLength(piece)
    if (bytes > maxBytes) {
      line = ''
      dropping = true
      onTooLong()
    } else {
      line += piece
    }
  }

  function write(chunk: string) {
    if (stopped || !chunk) return
    let start = afterCR && chunk.startsWith('\n') ? 1 : 0
    afterCR = chunk.endsWith('\r')
    const separator = /\r\n|[\r\n]/g
    separator.lastIndex = start
    for (let match; (match = separator.exec(chunk));) {
      append(chunk.slice(start, match.index))
      if (!dropping) onLine(line)
      if (stopped) return
      start = separator.lastIndex
      line = ''
      bytes = 0
      dropping = false
    }
    append(chunk.slice(start))
  }

  function stop() {
    stopped = true
    line = ''
  }

  function end() {
    if (line) onLine(line)
    stop()
  }
  return { write, end, stop }
}

/** 独占一个输出流，返回解除监听的函数。 */
export function eachLine(stream: Readable, onLine: (line: string) => void, opts: LineOptions): () => void {
  const reader = splitLines(onLine, opts)
  stream.setEncoding('utf8')
  stream.on('data', reader.write)
  stream.once('end', reader.end)
  stream.once('close', stop)
  function stop() {
    reader.stop()
    stream.off('data', reader.write)
    stream.off('end', reader.end)
    stream.off('close', stop)
  }
  return stop
}

/** 协议行可能是唯一的请求回复或收尾通知，丢失后必须走断线流程，不能一直挂着等。 */
export function readProtocolLines(stream: Readable, onLine: (line: string) => void, onFailure: (err: Error) => void) {
  let failed = false
  function fail(err: Error) {
    if (failed) return
    failed = true
    stop()
    stream.destroy()
    onFailure(err)
  }
  const stop = eachLine(stream, onLine, {
    onTooLong: () => fail(new Error('大脑单行输出超过 32 MiB，已断开本次连接。请缩小输出范围后重试。'))
  })
  stream.once('error', fail)
  return stop
}

/** 归档按块拉取，保留文件流背压，读取错误交给调用方。 */
export async function readFileLines(stream: Readable, onLine: (line: string) => void, onTooLong: () => void) {
  const reader = splitLines(onLine, { onTooLong })
  stream.setEncoding('utf8')
  for await (const chunk of stream) reader.write(chunk)
  reader.end()
}
