import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { allowedBrains, clearPendingHandoff, currentBrain, defaultDeepSeekIdentity, setCurrentBrain } from '../../src/main/brains/current'
import { loadSession, saveSession, sessionOlderThanFolder } from '../../src/main/brains/sessions'
import type { EmployeeConfig } from '../../src/shared/types'

function setup(cfg: EmployeeConfig) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crewdeck-current-brain-'))
  const state = path.join(root, 'state')
  const employee = path.join(root, '员工')
  fs.mkdirSync(employee)
  const brainFile = () => {
    const folder = path.join(state, '当前大脑')
    const name = fs.readdirSync(folder)[0]
    return name ? path.join(folder, name) : ''
  }
  return { root, state, employee, cfg, brainFile }
}

it('四家大脑对所有员工都开放，顺序固定', () => {
  const base: EmployeeConfig = { 格式: 1, 名字: '甲', 头衔: '测试', 主脑: 'codex', 能换成: [], 工作目录: '/' }
  for (const cfg of [base, { ...base, 主脑: 'claude' as const, 能换成: ['codex' as const] }, { ...base, 主脑: 'dsh' as const, 能换成: ['claude' as const, 'codex' as const] }]) {
    expect(allowedBrains(cfg)).toEqual(['codex', 'claude', 'dsh', 'zcode'])
  }
})

it('带身份的选择：同一个文件夹改头衔/能换成都留着；同名换人清掉', () => {
  const s = setup({ 格式: 1, 名字: '甲', 头衔: '测试', 主脑: 'codex', 能换成: [], 工作目录: '/' })
  try {
    setCurrentBrain(s.state, s.employee, 'claude', undefined, defaultDeepSeekIdentity(s.employee, s.cfg))
    expect(currentBrain(s.state, s.employee, s.cfg)).toBe('claude')
    expect(currentBrain(s.state, s.employee, { ...s.cfg, 头衔: '换个头衔', 能换成: [] })).toBe('claude')
    saveSession(s.state, s.employee, { 脑: 'claude', 会话: '旧会话' })
    fs.renameSync(s.employee, path.join(s.root, '旧员工'))
    fs.mkdirSync(s.employee)
    expect(currentBrain(s.state, s.employee, s.cfg)).toBe('codex')
    expect(loadSession(s.state, s.employee)).toBeUndefined()
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true })
  }
})

it('旧记录没有身份：文件比员工文件夹新就是同一个员工，照旧认并补身份；比文件夹早就是前任的', () => {
  const s = setup({ 格式: 1, 名字: '甲', 头衔: '测试', 主脑: 'codex', 能换成: ['claude'], 工作目录: '/' })
  try {
    setCurrentBrain(s.state, s.employee, 'dsh') // 先建出状态文件，再改成没有身份的旧格式
    const file = s.brainFile()
    fs.writeFileSync(file, JSON.stringify({ 脑: 'dsh' }))
    expect(currentBrain(s.state, s.employee, s.cfg)).toBe('dsh')
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).默认入口员工).toBe(defaultDeepSeekIdentity(s.employee, s.cfg))
    // 旧记录比现在这个文件夹还早：是前任留下的，不能算到新人头上
    fs.writeFileSync(file, JSON.stringify({ 脑: 'claude' }))
    const old = new Date(fs.statSync(s.employee).birthtimeMs - 60_000)
    fs.utimesSync(file, old, old)
    expect(currentBrain(s.state, s.employee, s.cfg)).toBe('codex')
    // 同一个路径真的换成一个新文件夹（文件夹比状态文件新）也一样
    fs.writeFileSync(file, JSON.stringify({ 脑: 'claude' }))
    fs.renameSync(s.employee, path.join(s.root, '旧员工'))
    fs.mkdirSync(s.employee)
    expect(currentBrain(s.state, s.employee, s.cfg)).toBe('codex')
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true })
  }
})

it('旧会话比员工文件夹早就是前任的，不能接；同一个文件夹的旧会话照接', () => {
  const s = setup({ 格式: 1, 名字: '甲', 头衔: '测试', 主脑: 'codex', 能换成: [], 工作目录: '/' })
  try {
    saveSession(s.state, s.employee, { 脑: 'codex', 会话: '旧会话' })
    expect(sessionOlderThanFolder(s.state, s.employee)).toBe(false)
    fs.renameSync(s.employee, path.join(s.root, '旧员工'))
    fs.mkdirSync(s.employee)
    expect(sessionOlderThanFolder(s.state, s.employee)).toBe(true)
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true })
  }
})

it('DeepSeek 的旧选择、待交接和清理照旧能用', () => {
  const s = setup({ 格式: 1, 名字: '甲', 头衔: '测试', 主脑: 'codex', 能换成: ['claude', 'dsh'], 工作目录: '/' })
  try {
    setCurrentBrain(s.state, s.employee, 'dsh', '0001-切换.md', defaultDeepSeekIdentity(s.employee, s.cfg))
    clearPendingHandoff(s.state, s.employee)
    expect(currentBrain(s.state, s.employee, { ...s.cfg, 头衔: '换个头衔' })).toBe('dsh')
    saveSession(s.state, s.employee, { 脑: 'dsh', 会话: '旧会话' })
    fs.renameSync(s.employee, path.join(s.root, '旧员工'))
    fs.mkdirSync(s.employee)
    expect(currentBrain(s.state, s.employee, s.cfg)).toBe('codex')
    expect(loadSession(s.state, s.employee)).toBeUndefined()
  } finally {
    fs.rmSync(s.root, { recursive: true, force: true })
  }
})
