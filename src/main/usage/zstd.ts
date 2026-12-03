import { zstdDecompressSync } from 'node:zlib'

// 从 CodePal 的 zstdFrames.mjs 照搬：Node 的 zstd 解压只解第一帧，DSH 会话日志是
// 多帧拼接的，必须自己按帧头走查边界，逐帧解压，末尾写了一半的残帧丢掉。

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const BLOCK_TYPE_RLE = 1

function findFrameEnd(buffer: Buffer, offset: number): number {
  if (offset + 4 > buffer.length) return -1
  if (!buffer.subarray(offset, offset + 4).equals(MAGIC)) return -1

  let cursor = offset + 4
  if (cursor >= buffer.length) return -1
  const descriptor = buffer[cursor]!
  cursor += 1

  const contentSizeFlag = descriptor >> 6
  const singleSegment = (descriptor >> 5) & 1
  const checksumFlag = (descriptor >> 2) & 1
  const dictionaryFlag = descriptor & 0x03

  if (!singleSegment) cursor += 1
  if (dictionaryFlag === 1) cursor += 1
  else if (dictionaryFlag === 2) cursor += 2
  else if (dictionaryFlag === 3) cursor += 4

  const contentSizeBytes = contentSizeFlag === 0
    ? (singleSegment ? 1 : 0)
    : (contentSizeFlag === 1 ? 2 : (contentSizeFlag === 2 ? 4 : 8))
  cursor += contentSizeBytes
  if (cursor > buffer.length) return -1

  for (;;) {
    if (cursor + 3 > buffer.length) return -1
    const header = buffer[cursor]! | (buffer[cursor + 1]! << 8) | (buffer[cursor + 2]! << 16)
    cursor += 3
    const isLastBlock = (header & 1) === 1
    const blockType = (header >> 1) & 0x03
    const blockSize = header >> 3
    cursor += blockType === BLOCK_TYPE_RLE ? 1 : blockSize
    if (isLastBlock) break
    if (cursor > buffer.length) return -1
  }

  if (checksumFlag === 1) cursor += 4
  return cursor > buffer.length ? -1 : cursor
}

export function splitZstdFrames(buffer: Buffer): {
  frames: Array<{ start: number; end: number }>
  tailOffset: number
  torn: boolean
} {
  const frames: Array<{ start: number; end: number }> = []
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { frames, tailOffset: 0, torn: false }
  let offset = 0
  let torn = false
  while (offset < buffer.length) {
    const end = findFrameEnd(buffer, offset)
    if (end <= offset) {
      torn = true
      break
    }
    frames.push({ start: offset, end })
    offset = end
  }
  return { frames, tailOffset: offset, torn }
}

export function* iterateZstdFrames(buffer: Buffer): Generator<Buffer> {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return
  const { frames } = splitZstdFrames(buffer)
  for (const frame of frames) {
    try {
      yield zstdDecompressSync(buffer.subarray(frame.start, frame.end))
    } catch {
      // 完整帧却解压失败：停在坏帧，保留此前已解出的内容。
      return
    }
  }
}

export function decompressFirstFrame(buffer: Buffer): Buffer {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return Buffer.alloc(0)
  const { frames } = splitZstdFrames(buffer)
  if (!frames.length) return Buffer.alloc(0)
  try {
    return zstdDecompressSync(buffer.subarray(frames[0]!.start, frames[0]!.end))
  } catch {
    return Buffer.alloc(0)
  }
}

export function decompressZstdFrames(buffer: Buffer): { buffer: Buffer; frames: number; tornBytes: number } {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { buffer: Buffer.alloc(0), frames: 0, tornBytes: 0 }
  const parts: Buffer[] = []
  let offset = 0
  while (offset < buffer.length) {
    const end = findFrameEnd(buffer, offset)
    if (end <= offset) break
    let decoded: Buffer
    try {
      decoded = zstdDecompressSync(buffer.subarray(offset, end))
    } catch {
      break
    }
    parts.push(decoded)
    offset = end
  }
  return { buffer: Buffer.concat(parts), frames: parts.length, tornBytes: buffer.length - offset }
}

/** 逐帧产出非空行，跨帧保留半行残片，帧边界落在行中间也不丢。 */
export function* iterateZstdLines(buffer: Buffer): Generator<string> {
  let pending = ''
  for (const frame of iterateZstdFrames(buffer)) {
    const parts = String(frame).split('\n')
    parts[0] = pending + (parts[0] ?? '')
    pending = parts.pop() ?? ''
    for (const part of parts) if (part.trim()) yield part
  }
  if (pending.trim()) yield pending
}