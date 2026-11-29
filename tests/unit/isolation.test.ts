import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { addMemory } from '../../src/main/memory/store'
import { Relay } from '../../src/main/relay'
import { detail } from '../../src/main/service'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, tempRoot, writeEmployee } from './helpers'

let relay: Relay | undefined
const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME }
let home = ''
beforeEach(() => {
  home = tempRoot()
  process.env.HOME = home
  process.env.CODEX_HOME = path.join(home, '.codex')
})
afterEach(() => {
  relay?.shutdown()
  relay = undefined
  process.env.HOME = saved.HOME
  if (saved.CODEX_HOME === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = saved.CODEX_HOME
})

describe('全局共用、隔不开的', () => {
  it('I1 主脑 Codex：列生效的全局说明、设置、两处全局技能（按 SKILL.md 认名字，嵌套、内置都算，坏链接空文件夹不算）', () => {
    const place = tempPlace()
    const codex = path.join(home, '.codex')
    const skill = (dir: string, name?: string) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'SKILL.md'), name ? `---\nname: ${name} # 注释\ndescription: x\n---\n正文` : '正文')
    }
    skill(path.join(codex, 'skills', 'folder-alias'), 'actual-name')
    skill(path.join(codex, 'skills', 'bundle', 'nested-skill'), 'nested-skill')
    skill(path.join(codex, 'skills', 'a', 'b', 'c', 'd', 'deep'), 'deep-nested')
    skill(path.join(codex, 'skills', 'folder-alias', 'inner'), 'inner-skill') // 技能里面再装的技能
    fs.mkdirSync(path.join(codex, 'skills', 'null-desc'), { recursive: true })
    fs.writeFileSync(path.join(codex, 'skills', 'null-desc', 'SKILL.md'), '---\nname: null-desc\ndescription: null\n---\n')
    fs.mkdirSync(path.join(codex, 'skills', 'empty-block'), { recursive: true })
    fs.writeFileSync(path.join(codex, 'skills', 'empty-block', 'SKILL.md'), '---\nname: empty-block\ndescription: |\n---\n')
    fs.mkdirSync(path.join(codex, 'skills', 'good-block'), { recursive: true })
    fs.writeFileSync(path.join(codex, 'skills', 'good-block', 'SKILL.md'), '---\nname: good-block\ndescription: |\n  多行说明\n---\n')
    skill(path.join(codex, 'skills', 'body-only')) // 没写名字和说明的不算
    fs.mkdirSync(path.join(codex, 'skills', 'no-desc'), { recursive: true })
    fs.writeFileSync(path.join(codex, 'skills', 'no-desc', 'SKILL.md'), '---\nname: no-desc\n---\n')
    skill(path.join(codex, 'skills', '.system', 'builtin'), 'builtin-skill')
    fs.mkdirSync(path.join(codex, 'skills', 'empty'), { recursive: true })
    fs.symlinkSync(path.join(home, 'nowhere'), path.join(codex, 'skills', 'broken'))
    skill(path.join(home, '.agents', 'skills', 'viral-title'), 'viral-title')
    fs.writeFileSync(path.join(codex, 'config.toml'), 'secret_like = "sk-not-read"\n')
    fs.writeFileSync(path.join(codex, 'AGENTS.md'), '  \n')
    writeEmployee(place.root, '甲', goodConfig({ 主脑: 'codex', 能换成: [] }))
    acceptGuard(place, '甲')
    const g = () => detail(place, '甲').全局共用
    expect(g().some((x) => /全局说明/.test(x.是什么))).toBe(false) // 全是空白的不算
    expect(g().find((x) => x.在哪 === path.join(codex, 'config.toml'))?.是什么).toMatch(/设置/)
    expect(g().find((x) => x.在哪 === path.join(codex, 'skills'))?.有).toEqual(['actual-name', 'builtin-skill', 'deep-nested', 'good-block', 'inner-skill', 'nested-skill'])
    expect(g().find((x) => x.在哪 === path.join(home, '.agents', 'skills'))?.有).toEqual(['viral-title'])
    expect(JSON.stringify(g())).not.toContain('sk-not-read') // 不读设置内容
    fs.writeFileSync(path.join(codex, 'AGENTS.md'), '全局规矩')
    expect(g().find((x) => /全局说明/.test(x.是什么))?.在哪).toBe(path.join(codex, 'AGENTS.md'))
    fs.writeFileSync(path.join(codex, 'AGENTS.override.md'), '临时规矩')
    expect(g().find((x) => /全局说明/.test(x.是什么))?.在哪).toBe(path.join(codex, 'AGENTS.override.md')) // 覆盖文件优先
  })

  it('I2 能换成 DeepSeek：列它的凭据文件，写明技能和会话隔开了', () => {
    const place = tempPlace()
    writeEmployee(place.root, '甲', goodConfig({ 主脑: 'codex', 能换成: ['dsh'] }))
    acceptGuard(place, '甲')
    const g = detail(place, '甲').全局共用
    const cred = g.find((x) => x.在哪 === path.join(home, '.dsh', '.credentials.yaml'))
    expect(cred?.是什么).toMatch(/凭据/)
    expect(g.some((x) => /DeepSeek Harness 也会读/.test(x.是什么))).toBe(false) // ~/.agents/skills 没装技能时不列
    const sk = path.join(home, '.agents', 'skills')
    fs.mkdirSync(path.join(sk, 'x', 'deeper', 'y'), { recursive: true })
    fs.writeFileSync(path.join(sk, 'x', 'SKILL.md'), '---\nname: bundle-skill\ndescription: d\n---\n')
    fs.writeFileSync(path.join(sk, 'flat.md'), '---\nname: flat-skill\ndescription: d\n---\n')
    fs.writeFileSync(path.join(sk, 'bad.md'), '---\nname: Not a slug!\ndescription: d\n---\n') // 它认不了的名字
    fs.writeFileSync(path.join(sk, 'x', 'deeper', 'y', 'SKILL.md'), '---\nname: nested-skill\ndescription: d\n---\n')
    const again = detail(place, '甲').全局共用.find((x) => /DeepSeek Harness 也会读/.test(x.是什么))
    expect(again?.有).toEqual(['bundle-skill', 'flat-skill']) // 照它的规矩：单个 .md 算、下一层算、更深的不算
  })
})

describe('员工之间隔开', () => {
  function two() {
    const place = tempPlace()
    const f = fakeEnv()
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const a = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'codex', 工作目录: '{根}/项目' }), '我是甲')
    const b = writeEmployee(place.root, '乙', goodConfig({ 名字: '乙员工', 主脑: 'codex', 工作目录: '{根}/项目' }), '我是乙')
    acceptGuard(place, '甲')
    acceptGuard(place, '乙')
    addMemory(a, '甲的秘密是红色雨伞')
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined)
    return { place, f, a, b }
  }

  it('I3 两个员工同时干活：说明里各有自己的记忆、没有对方的；对话各在各的文件夹', async () => {
    const { f, a, b } = two()
    addMemory(b, '乙的秘密是蓝色水杯')
    await relay!.send('甲', '越界') // 甲挂着一张卡，还在干活
    await until(() => relay!.pendingCards('甲').length > 0)
    await relay!.send('乙', '你好乙')
    await until(() => readLog(b).entries.some((e) => e.内容 === '结束'))
    const starts = f.read().filter((l) => l.类 === '开会话').map((l) => (l.参数 as { developerInstructions: string }).developerInstructions)
    const ofA = starts.find((x) => x.includes('「甲员工」'))!
    const ofB = starts.find((x) => x.includes('「乙员工」'))!
    expect(ofA).toContain('红色雨伞')
    expect(ofA).not.toContain('蓝色水杯')
    expect(ofB).toContain('蓝色水杯')
    expect(ofB).not.toContain('红色雨伞')
    expect(ofB).toMatch(/别的员工/)
    relay!.answer('甲', relay!.pendingCards('甲')[0]!, { 允许: false })
    await until(() => readLog(a).entries.some((e) => e.内容 === '结束'))
    // 两人都收完尾再查：各自的话、回复、卡都只在自己的文件夹
    const la = readLog(a).entries.map((e) => JSON.stringify(e.内容))
    const lb = readLog(b).entries.map((e) => JSON.stringify(e.内容))
    expect(la.some((x) => x.includes('越界'))).toBe(true)
    expect(la.some((x) => x.includes('你好乙'))).toBe(false)
    expect(lb.some((x) => x.includes('你好乙'))).toBe(true)
    expect(lb.some((x) => x.includes('越界'))).toBe(false)
    expect(readLog(b).entries.some((e) => e.类 === '确认')).toBe(false)
    // 乙的对话里员工说的每一句都是回乙那一句的，甲那一轮的回复一句不混进来
    const saidB = readLog(b).entries.filter((e) => e.类 === '员工').map((e) => String(e.内容))
    expect(saidB.length).toBeGreaterThan(0)
    expect(saidB.every((x) => x.includes('你好乙'))).toBe(true)
    expect(readLog(a).entries.filter((e) => e.类 === '员工').length).toBeGreaterThan(0)
  })

  it('I4 乙的窗口点甲的卡：拒绝，甲那张卡还挂着、还能点', async () => {
    const { a } = two()
    await relay!.send('甲', '越界')
    await until(() => relay!.pendingCards('甲').length > 0)
    const card = relay!.pendingCards('甲')[0]!
    expect(() => relay!.answer('乙', card, { 允许: true })).toThrow()
    expect(relay!.pendingCards('甲')).toEqual([card])
    relay!.answer('甲', card, { 允许: false })
    await until(() => readLog(a).entries.some((e) => e.内容 === '结束'))
  })
})

