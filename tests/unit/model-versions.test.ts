import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ModelVersions, scanClaudeModels, VERSIONS_FILE } from '../../src/main/brains/model-versions'

// 模型下拉每项带实际版本号（#47）：从本机 Claude Code 的会话记录里只认 model 字段，记一份「简称→版本」

const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-mv-${tag}-`))
const assistant = (model: string) => JSON.stringify({ type: 'assistant', message: { id: 'm', role: 'assistant', model, content: [{ type: 'text', text: '好' }] } })

/** 造一份假的会话记录，改动时间拨到 minutesAgo 分钟前。 */
function seed(root: string, rel: string, lines: string[], minutesAgo: number): string {
  const file = path.join(root, 'projects', rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.join('\n') + '\n')
  const t = new Date(Date.now() - minutesAgo * 60000)
  fs.utimesSync(file, t, t)
  return file
}

describe('#47 模型版本号', () => {
  it('M1 四个简称各取最近见过的版本：新文件、文件里靠后的行优先，子代理的记录也算；没见过的简称不编', async () => {
    const root = tmp('claude')
    seed(root, 'proj-a/old.jsonl', [assistant('claude-opus-5-4'), assistant('claude-haiku-4-5-20251001')], 600)
    seed(root, 'proj-b/new.jsonl', [assistant('claude-opus-5-4'), assistant('claude-opus-5-5'), assistant('claude-fable-5-2')], 5)
    seed(root, 'proj-b/new/subagents/agent-1.jsonl', [assistant('claude-sonnet-5-5')], 10)
    const got = await scanClaudeModels(root)
    expect(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.全名]))).toEqual({
      opus: 'claude-opus-5-5',
      fable: 'claude-fable-5-2',
      sonnet: 'claude-sonnet-5-5',
      haiku: 'claude-haiku-4-5-20251001'
    })
  })

  it('M2 只认 assistant 那一行自己的 model 字段：工具参数里的、你说的话里的、合成的都不算', async () => {
    const root = tmp('claude')
    seed(root, 'p/s.jsonl', [
      assistant('claude-sonnet-5-5'),
      // 派子代理时工具参数里写的 model：不是它实际在用的
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'tool_use', input: { model: 'claude-opus-1-0' } }] } }),
      // 你说的话里提到的
      JSON.stringify({ type: 'user', message: { role: 'user', content: '用 "model":"claude-haiku-9-9" 试试' }, model: 'claude-haiku-9-9' }),
      assistant('<synthetic>')
    ], 1)
    const got = await scanClaudeModels(root)
    expect(Object.keys(got)).toEqual(['sonnet'])
    expect(got.sonnet?.全名).toBe('claude-sonnet-5-5')
  })

  it('M3 坏行、半截的行、空文件、目录读不到都不报错，当没见过', async () => {
    const root = tmp('claude')
    seed(root, 'p/bad.jsonl', ['{坏的', '', 'null', '{"type":"assistant","message":{"model":', assistant('claude-fable-5-2')], 1)
    seed(root, 'p/empty.jsonl', [], 1)
    expect((await scanClaudeModels(root)).fable?.全名).toBe('claude-fable-5-2')
    await expect(scanClaudeModels(path.join(root, '没有这个'))).resolves.toEqual({})
    const notDir = path.join(tmp('claude'), 'projects')
    fs.writeFileSync(notDir, 'x')
    await expect(scanClaudeModels(path.dirname(notDir))).resolves.toEqual({})
  })

  it('M4 大文件只读尾部：前面很早的行不读', async () => {
    const root = tmp('claude')
    const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(1000) } })
    seed(root, 'p/big.jsonl', [assistant('claude-haiku-5-5'), ...Array(2000).fill(filler), assistant('claude-opus-5-5')], 1)
    const got = await scanClaudeModels(root, { tailBytes: 64 * 1024 })
    expect(got.opus?.全名).toBe('claude-opus-5-5')
    expect(got.haiku).toBeUndefined()
  })

  it('M5 读到的记进 Crewdeck 状态目录；下次打开、记录目录没了也照样有', async () => {
    const root = tmp('claude')
    const state = tmp('state')
    seed(root, 'p/s.jsonl', [assistant('claude-opus-5-5'), assistant('claude-fable-5-2')], 1)
    const changes: Array<Record<string, string>> = []
    const a = new ModelVersions(state, (v) => changes.push(v))
    expect(a.get()).toEqual({})
    await a.refresh(root)
    expect(a.get()).toEqual({ opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' })
    expect(changes.at(-1)).toEqual({ opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' })
    expect(fs.existsSync(path.join(state, VERSIONS_FILE))).toBe(true)
    const b = new ModelVersions(state)
    await b.refresh(path.join(root, '没有这个'))
    expect(b.get()).toEqual({ opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' })
    // 记录文件坏了：当没见过，不报错
    fs.writeFileSync(path.join(state, VERSIONS_FILE), '{坏的')
    expect(new ModelVersions(state).get()).toEqual({})
  })

  it('M6 员工开工报的版本优先：和记录不一样时改记录；之后记录里没有新东西就不盖它，记录里出现了新的才听记录', async () => {
    const root = tmp('claude')
    const state = tmp('state')
    seed(root, 'p/s.jsonl', [assistant('claude-fable-5-2'), assistant('claude-opus-5-5')], 30)
    const v = new ModelVersions(state)
    await v.refresh(root)
    v.report('claude-fable-5-3')
    expect(v.get().fable).toBe('claude-fable-5-3')
    await v.refresh(root)
    expect(v.get()).toEqual({ fable: 'claude-fable-5-3', opus: 'claude-opus-5-5' })
    expect(new ModelVersions(state).get().fable).toBe('claude-fable-5-3')
    // 之后你在终端里用了新的版本：记录里出现了新东西，照最近见到的改（员工报过的也改）
    seed(root, 'p/later.jsonl', [assistant('claude-fable-5-4'), assistant('claude-opus-5-6')], 0)
    await v.refresh(root)
    expect(v.get()).toEqual({ fable: 'claude-fable-5-4', opus: 'claude-opus-5-6' })
    // 员工再报：以它为准；重开、记录没变，不盖它
    v.report('claude-opus-5-5')
    const again = new ModelVersions(state)
    await again.refresh(root)
    expect(again.get()).toEqual({ fable: 'claude-fable-5-4', opus: 'claude-opus-5-5' })
    // 只报了简称、认不出是哪个简称的、别家的：不记
    v.report('opus')
    v.report('claude-mystery-1')
    v.report('gpt-5.5')
    expect(new ModelVersions(state).get()).toEqual({ fable: 'claude-fable-5-4', opus: 'claude-opus-5-5' })
    expect(v.get()).toEqual({ fable: 'claude-fable-5-4', opus: 'claude-opus-5-5' })
  })
})
