import { PassThrough } from 'node:stream'
import { expect, it } from 'vitest'
import { eachLine } from '../../src/main/lines'

it('按字节限制，跨块中文、CRLF、单独 CR、空行和末尾半行都能保留', async () => {
  const stream = new PassThrough()
  const lines: string[] = []
  const over: number[] = []
  eachLine(stream, line => lines.push(line), { maxBytes: 6, onTooLong: () => over.push(lines.length) })
  for (const byte of Buffer.from('中文\r\n\n123\r好\n末尾')) stream.write(Buffer.of(byte))
  stream.end()
  await new Promise(resolve => stream.once('end', resolve))
  expect(lines).toEqual(['中文', '', '123', '好', '末尾'])
  expect(over).toEqual([])
})

it('没等到换行也要立即报告，整行只报一次，恢复后再次超限仍有效', () => {
  const stream = new PassThrough()
  const lines: string[] = []
  const over: number[] = []
  eachLine(stream, line => lines.push(line), { maxBytes: 4, onTooLong: () => over.push(lines.length) })
  stream.write('好\n1234')
  expect(over).toEqual([])
  stream.write('5')
  expect(over).toEqual([1])
  stream.write('xxx')
  stream.write('tail\nok\n中文\nok2\n')
  expect(lines).toEqual(['好', 'ok', 'ok2'])
  expect(over).toEqual([1, 2])
  stream.end()
})

it('停止后同一块中后面的内容也不再交给调用者', () => {
  const stream = new PassThrough()
  const lines: string[] = []
  const stop = eachLine(stream, line => {
    lines.push(line)
    stop()
  }, { onTooLong: () => { throw new Error('意外超限') } })
  stream.end('a\nb\nc')
  expect(lines).toEqual(['a'])
})
