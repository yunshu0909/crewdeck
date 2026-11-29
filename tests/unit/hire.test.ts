import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { hire, listDrafts, list } from '../../src/main/service'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const BLANK = path.join(REPO, 'templates', '空白员工')

function draft(root: string, folder: string, over: Record<string, unknown> = {}, whoami = '我是笔记员，每周帮老板整理笔记。往外发东西先问老板。') {
  const dir = path.join(root, '总管的桌面', '草稿', folder)
  fs.cpSync(BLANK, dir, { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '员工.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify({ ...cfg, 名字: folder, 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: `{根}/${folder}的桌面`, ...over }, null, 2))
  fs.writeFileSync(path.join(dir, '我是谁.md'), whoami)
  return dir
}

describe('0.7 草稿和入职', () => {
  it('H1 列出总管桌面上的草稿：名字、头衔、大脑、工作目录、我是谁、方法文件；没问题的可以入职；隐藏的、不是文件夹的不列', () => {
    const place = tempPlace()
    draft(place.root, '笔记员')
    fs.mkdirSync(path.join(place.root, '总管的桌面', '草稿', '.写到一半'), { recursive: true })
    fs.writeFileSync(path.join(place.root, '总管的桌面', '草稿', '说明.txt'), 'x')
    const d = listDrafts(place)
    expect(d).toHaveLength(1)
    expect(d[0]).toMatchObject({ id: '笔记员', 名字: '笔记员', 头衔: '每周整理笔记', 主脑: 'codex', 工作目录: '{根}/笔记员的桌面', 问题: [] })
    expect(d[0]!.我是谁).toContain('每周帮老板整理笔记')
    expect(d[0]!.方法).toEqual(['方法/做事方法.md'])
    expect(typeof d[0]!.凭据).toBe('string')
    expect(listDrafts(tempPlace())).toEqual([])
  })
  it('H2 入职：挪进员工名册，不用再过目，草稿里没了；你看过之后草稿又被改了要重新看', () => {
    const place = tempPlace()
    const dir = draft(place.root, '笔记员')
    const seen = listDrafts(place)[0]!
    fs.appendFileSync(path.join(dir, '我是谁.md'), '\n偷偷加一句')
    expect(() => hire(place, '笔记员', seen.凭据)).toThrow(/重新看/)
    const again = listDrafts(place)[0]!
    const l = hire(place, '笔记员', again.凭据)
    expect(l.find((e) => e.id === '笔记员')).toMatchObject({ 名字: '笔记员', 核对: { 状态: '一致' }, 问题: [] })
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.readFileSync(path.join(place.root, '员工', '笔记员', '我是谁.md'), 'utf8')).toContain('偷偷加一句')
    expect(listDrafts(place)).toEqual([])
  })
  it('H3 入职前拦下并说清：文件夹或名字和已有员工重、格式不对、工作目录写错或不存在或在员工文件夹里、记忆对话交接不空、有链接', () => {
    const place = tempPlace()
    writeEmployee(place.root, '阿甲', goodConfig({ 名字: '阿甲' }))
    draft(place.root, '阿甲')
    draft(place.root, '重名', { 名字: '阿甲' })
    draft(place.root, '坏格式', { 主脑: 'gpt' })
    draft(place.root, '目录不在', { 工作目录: '/no/such/dir/at/all' })
    draft(place.root, '目录写法', { 工作目录: 'projects/x' })
    draft(place.root, '目录越界', { 工作目录: '{根}/员工/阿甲' })
    const mem = draft(place.root, '带记忆')
    fs.writeFileSync(path.join(mem, '记忆', '20261128-老板喜欢短句.md'), '老板喜欢短句')
    const talk = draft(place.root, '带对话')
    fs.writeFileSync(path.join(talk, '对话', '0001.jsonl'), '{"序号":1}\n')
    const link = draft(place.root, '带链接')
    fs.symlinkSync('/etc/hosts', path.join(link, '方法', '别处.md'))
    const by = Object.fromEntries(listDrafts(place).map((d) => [d.id, d.问题.join('；')]))
    expect(by['阿甲']).toMatch(/已经有.*阿甲/)
    expect(by['重名']).toMatch(/名字.*阿甲/)
    expect(by['坏格式']).toMatch(/主脑/)
    expect(by['目录不在']).toMatch(/工作目录.*不存在/)
    expect(by['目录写法']).toMatch(/工作目录/)
    expect(by['目录越界']).toMatch(/工作目录/)
    expect(by['带记忆']).toMatch(/记忆/)
    expect(by['带对话']).toMatch(/对话/)
    expect(by['带链接']).toMatch(/链接/)
    const d = listDrafts(place).find((x) => x.id === '带记忆')!
    expect(() => hire(place, '带记忆', d.凭据)).toThrow(/记忆/)
    expect(list(place).map((e) => e.id)).toEqual(['阿甲'])
  })
})

describe('0.7 草稿和入职：首审补的', () => {
  it('H5 用了移走的旧员工的文件夹名：入职时清掉它留下的会话、当前大脑', async () => {
    const { saveSession, loadSession } = await import('../../src/main/brains/sessions')
    const { setCurrentBrain } = await import('../../src/main/brains/current')
    const place = tempPlace()
    const old = writeEmployee(place.root, '笔记员', goodConfig({ 名字: '旧笔记员', 能换成: ['claude'] }))
    saveSession(place.state, old, { 脑: 'codex', 会话: 'old-thread' })
    setCurrentBrain(place.state, old, 'claude')
    fs.rmSync(old, { recursive: true })
    draft(place.root, '笔记员')
    hire(place, '笔记员', listDrafts(place)[0]!.凭据)
    const dir = path.join(place.root, '员工', '笔记员')
    expect(loadSession(place.state, dir)).toBeUndefined()
    expect(fs.readdirSync(path.join(place.state, '当前大脑')).length).toBe(0)
  })
  it('H6 再拦几种：工作目录是个文件、大小写不同的重名、工作记录不空、对话不是文件夹、硬链接；一份读不出不连累别的', () => {
    const place = tempPlace()
    writeEmployee(place.root, 'editor', goodConfig({ 名字: 'editor' }))
    fs.writeFileSync(path.join(place.root, '一个文件'), 'x')
    draft(place.root, '目录是文件', { 工作目录: '{根}/一个文件' })
    draft(place.root, 'Editor')
    const log = draft(place.root, '带记录')
    fs.writeFileSync(path.join(log, '工作记录', '2026-11-01.md'), '旧记录')
    const talk = draft(place.root, '对话是文件')
    fs.rmSync(path.join(talk, '对话'), { recursive: true })
    fs.writeFileSync(path.join(talk, '对话'), 'x')
    const hard = draft(place.root, '带硬链接')
    fs.linkSync(path.join(hard, '我是谁.md'), path.join(hard, '方法', '同一个.md'))
    const locked = draft(place.root, '读不出')
    fs.chmodSync(path.join(locked, '方法'), 0o000)
    draft(place.root, '好的')
    try {
      const by = Object.fromEntries(listDrafts(place).map((d) => [d.id, d.问题.join('；')]))
      expect(by['目录是文件']).toMatch(/是一个文件/)
      expect(by['Editor']).toMatch(/大小写/)
      expect(by['带记录']).toMatch(/工作记录/)
      expect(by['对话是文件']).toMatch(/对话.*文件夹/)
      expect(by['带硬链接']).toMatch(/链接/)
      expect(by['好的']).toBe('')
      expect(Object.keys(by)).toContain('读不出')
    } finally {
      fs.chmodSync(path.join(locked, '方法'), 0o755)
    }
  })
  it('H7 草稿页列出入职时一起认下的设置原文', () => {
    const place = tempPlace()
    const dir = draft(place.root, '笔记员', { 环境变量: { codex: { SHIPWRIGHT_HOME: '~/.shipwright-codex' } } })
    fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ codex: { 模型: 'gpt-x' } }))
    const d = listDrafts(place)[0]!
    expect(d.设置原文).toContain('SHIPWRIGHT_HOME')
    expect(d.设置原文).toContain('gpt-x')
  })
})

describe('0.7 草稿和入职：复查补的', () => {
  it('H9 草稿页的设置原文、我是谁打码（钥匙不露明文）', () => {
    const place = tempPlace()
    draft(place.root, '笔记员', { 备注: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' }, '我是笔记员。钥匙 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789')
    const d = listDrafts(place)[0]!
    expect(d.设置原文).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789')
    expect(d.我是谁).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789')
  })
  it('H10 同名旧员工留下的过目记录：入职时清掉（挪的时候又被改了，就要你重新过目，不沿用旧的）', async () => {
    const { checkGuard, acceptGuard } = await import('../../src/main/employees/guard')
    const place = tempPlace()
    const old = writeEmployee(place.root, '笔记员', goodConfig({ 名字: '旧笔记员' }))
    acceptGuard(place, '笔记员')
    fs.rmSync(old, { recursive: true })
    draft(place.root, '笔记员')
    hire(place, '笔记员', listDrafts(place)[0]!.凭据)
    expect(checkGuard(place, '笔记员').状态).toBe('一致')
    expect(fs.readFileSync(path.join(place.root, '员工', '笔记员', '员工.json'), 'utf8')).toContain('笔记员')
  })
})

describe('0.7 草稿和入职：体检补的', () => {
  it('H12 模板自带的 MEMORY.md、记录.md 被换成旧内容要拦；工作目录把 Crewdeck 数据包在里面要拦；头衔里的钥匙打码；同名旧员工没记下的回答清掉', () => {
    const place = tempPlace()
    const mem = draft(place.root, '旧记忆', {})
    fs.writeFileSync(path.join(mem, '记忆', 'MEMORY.md'), '- 老板的银行卡密码在 xx')
    draft(place.root, '包住数据', { 工作目录: path.dirname(place.root) })
    draft(place.root, '头衔带钥匙', { 头衔: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789' })
    const by = Object.fromEntries(listDrafts(place, BLANK).map((d) => [d.id, d]))
    expect(by['旧记忆']!.问题.join('；')).toMatch(/MEMORY\.md/)
    expect(by['包住数据']!.问题.join('；')).toMatch(/包在里面/)
    expect(by['头衔带钥匙']!.头衔).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789')
  })
})
