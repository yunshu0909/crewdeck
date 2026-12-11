import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO } from './helpers'

// 第 5 条否决：Crewdeck 不开任何网络端口。源码里不许出现建服务、监听端口的写法。
describe('不开端口', () => {
  it('U12 源码里没有建服务或监听端口', () => {
    const files = (fs.readdirSync(path.join(REPO, 'src'), { recursive: true }) as string[])
      .filter((f) => /\.(ts|tsx)$/.test(f))
    expect(files.length).toBeGreaterThan(5)
    const bad: string[] = []
    for (const f of files) {
      const text = fs.readFileSync(path.join(REPO, 'src', f), 'utf8')
        // These imports expose only the outbound download client.
        .replace(/^import \{ get as getHttp, type IncomingMessage \} from 'node:http'$/m, '')
        .replace(/^import \{ get as getHttps \} from 'node:https'$/m, '')
      if (/createServer|\.listen\(|from ['"]node:(net|http|https|dgram)['"]|require\(['"](net|http|https)['"]\)/.test(text)) bad.push(f)
    }
    expect(bad).toEqual([])
  })
})

describe('页面不插网页代码', () => {
  it('U15 src/renderer 里不出现 dangerouslySetInnerHTML、innerHTML', () => {
    const dir = path.join(REPO, 'src', 'renderer')
    const files = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f))
    const bad = files.filter((f) => /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    expect(bad).toEqual([])
  })
})
