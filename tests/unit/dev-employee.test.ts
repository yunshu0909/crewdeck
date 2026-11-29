import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseConfig } from '../../src/main/employees/format'
import { envFor } from '../../src/main/employees/extras'
import { acceptGuard } from '../../src/main/employees/guard'
import { detail, list } from '../../src/main/service'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

const cfgWith = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(JSON.stringify(goodConfig())), ...extra })

describe('研发员工要的两样', () => {
  it('D1 按大脑带环境变量：只收 *_HOME/_DIR/_PATH/_FILE、值是路径；像钥匙的、换服务地址的、PATH 这类不收', () => {
    const ok = parseConfig(cfgWith({ 环境变量: { codex: { SHIPWRIGHT_HOME: '~/.shipwright-codex' } } }))
    expect(ok.problems).toEqual([])
    expect(ok.config!.环境变量).toEqual({ codex: { SHIPWRIGHT_HOME: '~/.shipwright-codex' } })
    for (const bad of [
      { codex: { OPENAI_API_KEY: '/x' } },
      { codex: { ANTHROPIC_BASE_URL: '/x' } },
      { codex: { PATH: '/x' } },
      { codex: { MY_TOKEN_FILE: '/x' } },
      { codex: { GH_CONFIG_DIR: '/x' } },
      { codex: { SHIPWRIGHT_HOME: 'relative/x' } },
      { codex: { SHIPWRIGHT_HOME: '/x\nY=1' } },
      { gemini: { SHIPWRIGHT_HOME: '/x' } },
      'abc'
    ]) {
      const r = parseConfig(cfgWith({ 环境变量: bad }))
      expect(r.problems.join(''), JSON.stringify(bad)).toMatch(/环境变量/)
    }
  })

  it('D2 起哪个大脑就带哪一份；~ 换成家目录；别的大脑不带', () => {
    const cfg = parseConfig(cfgWith({ 环境变量: { codex: { SHIPWRIGHT_HOME: '~/.shipwright-codex' } } })).config!
    const base = { PATH: '/usr/bin' }
    expect(envFor(cfg, 'codex', base, '/home/me')).toEqual({ PATH: '/usr/bin', SHIPWRIGHT_HOME: '/home/me/.shipwright-codex' })
    expect(envFor(cfg, 'claude', base, '/home/me')).toEqual({ PATH: '/usr/bin' })
    // 从设了 SHIPWRIGHT_HOME 的终端打开 Crewdeck：没给这个大脑写的清掉
    expect(envFor(cfg, 'claude', { ...base, SHIPWRIGHT_HOME: '/elsewhere' }, '/home/me')).toEqual({ PATH: '/usr/bin' })
  })

  it('D3 要装的软件：档案里列出名字、在哪、装没装；写错了算设置有问题', () => {
    const place = tempPlace()
    const there = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-'))
    writeEmployee(place.root, '研发', JSON.parse(cfgWith({ 要装的软件: [{ 名字: 'Shipwright', 在哪: there }, { 名字: '别的', 在哪: '/nope/x' }] })))
    acceptGuard(place, '研发')
    const d = detail(place, '研发')
    expect(d.要装的软件).toEqual([
      { 名字: 'Shipwright', 在哪: there, 装了: true },
      { 名字: '别的', 在哪: '/nope/x', 装了: false }
    ])
    writeEmployee(place.root, '坏的', JSON.parse(cfgWith({ 要装的软件: [{ 名字: 1 }] })))
    writeEmployee(place.root, '相对', JSON.parse(cfgWith({ 要装的软件: [{ 名字: 'x', 在哪: './工具' }] })))
    expect(list(place).find((e) => e.id === '坏的')!.问题.join('')).toMatch(/要装的软件/)
    expect(list(place).find((e) => e.id === '相对')!.问题.join('')).toMatch(/要装的软件/)
  })
})
