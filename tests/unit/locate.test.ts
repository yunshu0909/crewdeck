import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { brainEnv, cleanEnv, locateProgram } from '../../src/main/brains/locate'
import { buildInstructions } from '../../src/main/brains/instructions'
import { clearSession, loadSession, saveSession } from '../../src/main/brains/sessions'
import { MASK, redact, redactDeep } from '../../src/main/conversation/redact'
import { tempRoot } from './helpers'

describe('找程序、干净环境、说明、会话号', () => {
  it('L1 去掉改地址和钥匙的变量，代理和别的照留', () => {
    const out = cleanEnv({ PATH: '/bin', HOME: '/h', HTTPS_PROXY: 'p', OPENAI_API_KEY: 'k', OPENAI_BASE_URL: 'u', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', ANTHROPIC_AUTH_TOKEN: 't', CODEX_API_KEY: 'c', DEEPSEEK_API_KEY: 'd', CLAUDE_CODE_USE_BEDROCK: '1', CREWDECK_HOME: '/x', CODEX_HOME: '/c' })
    expect(Object.keys(out).sort()).toEqual(['CODEX_HOME', 'HOME', 'HTTPS_PROXY', 'PATH'])
  })

  it('L2 在 PATH 里找；测试用的替身只在测试模式认', () => {
    const dir = tempRoot()
    const prog = path.join(dir, 'codex')
    fs.writeFileSync(prog, '#!/bin/sh\n')
    fs.chmodSync(prog, 0o755)
    expect(locateProgram('codex', { PATH: dir })).toBe(prog)
    expect(locateProgram('codex', { PATH: '/nonexistent', CREWDECK_BRAIN_CODEX: prog })).not.toBe(prog)
    expect(locateProgram('codex', { PATH: '/nonexistent', CREWDECK_BRAIN_CODEX: prog, CREWDECK_TEST: '1' })).toBe(prog)
  })

  it('L3 员工说明带上我是谁、工作目录、记住的规矩、对话在哪', () => {
    const s = buildInstructions({ 名字: '演练员工', 头衔: '试做小事', 我是谁: '我是演练员工。', 文件夹: '/r/员工/演练员工', 工作目录: '/r/演练项目', 方法: ['方法/做事方法.md'], 记忆: ['老板是船长'] })
    for (const want of ['演练员工', '我是演练员工。', '/r/演练项目', '记住：', '进度：', '/r/员工/演练员工/对话', '方法/做事方法.md', '老板是船长']) expect(s).toContain(want)
  })

  it('L4 会话号存在状态目录、按员工文件夹记', () => {
    const state = tempRoot()
    const dir = tempRoot()
    expect(loadSession(state, dir)).toBeUndefined()
    saveSession(state, dir, { 脑: 'codex', 会话: 't-1' })
    expect(loadSession(state, dir)).toEqual({ 脑: 'codex', 会话: 't-1' })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('L5 上一件留下的：冒号下一行的引号钥匙打掉；用量数字不打；单纯的 token 照打', () => {
    const out = redact('{\n  "token":\n    "SyntheticNextLine99"\n}')
    expect(out).not.toContain('SyntheticNextLine99')
    expect(out).toContain(MASK)
    const usage = redactDeep({ tokenUsage: { inputTokens: 12345, outputTokens: 6789, totalTokens: 19134 }, token: 'SyntheticPlain99' }) as Record<string, unknown>
    expect(usage.tokenUsage).toEqual({ inputTokens: 12345, outputTokens: 6789, totalTokens: 19134 })
    expect(usage.token).toBe(MASK)
    expect(redact('token:\n下一步点击')).toBe('token:\n下一步点击')
  })
})

describe('审核后补的（找程序、打码、会话）', () => {
  it('L6 从桌面打开时 PATH 很短，给大脑的 PATH 补上常见安装位置', () => {
    const p = brainEnv({ PATH: '/usr/bin:/bin' }).PATH!.split(':')
    expect(p).toContain('/opt/homebrew/bin')
    expect(p).toContain('/usr/local/bin')
  })

  it('L7 用量类字段只放行纯数字；apiTokens、refresh_tokens 的字照打', () => {
    const out = redactDeep({ apiTokens: 'SyntheticApi99', refresh_tokens: ['SyntheticRef99'], inputTokens: 'SyntheticStr99', usage: { totalTokens: 42 } }) as Record<string, unknown>
    expect(JSON.stringify(out)).not.toMatch(/Synthetic/)
    expect(out.usage).toEqual({ totalTokens: 42 })
  })

  it('L8 同名员工删了重建，旧会话号清掉', () => {
    const state = tempRoot()
    const dir = tempRoot()
    saveSession(state, dir, { 脑: 'codex', 会话: 'old' })
    clearSession(state, dir)
    expect(loadSession(state, dir)).toBeUndefined()
  })
})

describe('首审后补的打码', () => {
  it('L9 文字里的用量数字照留；passwordAccount 不当计数；冒号下一行带标点的钥匙打掉', () => {
    expect(redact('这次 tokenUsage: 12345，inputTokens=6789')).toBe('这次 tokenUsage: 12345，inputTokens=6789')
    expect(redact('passwordAccount: SyntheticPwd99')).not.toContain('SyntheticPwd99')
    expect(redactDeep({ passwordAccount: 'SyntheticPwd99' })).toEqual({ passwordAccount: MASK })
    expect(redact('{\n  "token":\n    "abc!def#ghi$99"\n}')).not.toContain('abc!def#ghi$99')
  })
})

describe('复查后补的打码', () => {
  it('L10 冒号下一行带空格的引号值打掉；用量数字后跟句号照留', () => {
    expect(redact('password:\n  "Synthetic Multi Word99"')).not.toContain('Synthetic Multi Word99')
    expect(redact('tokenUsage: 12345.')).toBe('tokenUsage: 12345.')
  })
})

describe('0.1 留下的：命令输出打码', () => {
  it('O1 私钥开头和超长日志挤在同一行：正文照样打掉', async () => {
    const { redactOutput } = await import('../../src/main/conversation/redact')
    const out = ['正常一行', 'x'.repeat(2500) + '-----BEGIN RSA PRIVATE KEY-----', 'SyntheticKeyBody0123456789', '-----END RSA PRIVATE KEY-----', '最后一行'].join('\n')
    const r = redactOutput(out)
    expect(r).not.toContain('SyntheticKeyBody0123456789')
    expect(r).toContain('最后一行')
  })

  it('O2 很宽的日志（500 行、每行 1900 字）打码结果对、不卡死', async () => {
    const { redactOutput } = await import('../../src/main/conversation/redact')
    const line = 'aB3'.repeat(633)
    const lines = Array.from({ length: 500 }, () => line)
    // 埋一个要打掉的值、一行该留的正常字，验打码结果本身
    lines[480] = `${'aB3'.repeat(600)} password: "SyntheticWide99"`
    lines[499] = '最后一行照留'
    const out = lines.join('\n')
    // 量这段打码自己用掉的处理器时间，不量钟表：几套测试一起跑、机器忙时钟表会被别的进程拉长（#52 那次 3.23 秒），
    // 处理器时间不会。防的是打码卡死（那会是几秒到几分钟的处理器时间）；单跑约 0.3～0.5 秒。
    const cpu0 = process.cpuUsage()
    const r = redactOutput(out)
    const cpu = process.cpuUsage(cpu0)
    expect(r).not.toContain('SyntheticWide99')
    expect(r.split('\n')).toHaveLength(40)
    expect(r.split('\n').at(-1)).toBe('最后一行照留')
    expect(r.split('\n').at(-2)).toBe(line)
    expect((cpu.user + cpu.system) / 1000).toBeLessThan(3000)
  })
})
