import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { tempPlace, goodConfig, writeEmployee } from './helpers'

describe('0.6 模型和思考等级', () => {
  it('B1 每个员工各记各的、写在员工文件夹的「大脑设置.json」里；没写就是照它自己的设置；清空一项就删掉那项', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({}))
    expect(readBrainSettings(dir)).toEqual({})
    writeBrainSetting(dir, 'claude', { 模型: 'opus', 思考: 'high' })
    writeBrainSetting(dir, 'codex', { 模型: 'gpt-fake-big' })
    expect(readBrainSettings(dir)).toEqual({ claude: { 模型: 'opus', 思考: 'high' }, codex: { 模型: 'gpt-fake-big' } })
    expect(JSON.parse(fs.readFileSync(path.join(dir, '大脑设置.json'), 'utf8')).claude.模型).toBe('opus')
    writeBrainSetting(dir, 'claude', { 模型: undefined, 思考: 'high' })
    expect(readBrainSettings(dir).claude).toEqual({ 思考: 'high' })
  })
  it('B2 名字不写死（列表是各家报的），只拦带空格、路径这类不安全的；乱写的、坏文件当没写', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({}))
    expect(() => writeBrainSetting(dir, 'claude', { 模型: 'gpt 5' })).toThrow(/不认/)
    expect(() => writeBrainSetting(dir, 'dsh', { 模型: 'gpt-6', 思考: 'hi gh' })).toThrow(/不认/)
    writeBrainSetting(dir, 'dsh', { 模型: 'deepseek-v4-pro', 思考: 'off' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'deepseek-v4-pro', 思考: 'off' })
    writeBrainSetting(dir, 'dsh', { 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017', 思考: 'medium' })
    for (const 模型 of ['../x', 'a b/c', 'baiduqianfan/../x', 'baiduqianfan/a b']) {
      expect(() => writeBrainSetting(dir, 'dsh', { 模型 })).toThrow(/不认/)
    }
    writeBrainSetting(dir, 'dsh', { 模型: 'deepseek-v4-pro', 思考: 'off' })
    const other = writeEmployee(place.root, '乙', goodConfig({}))
    writeBrainSetting(other, 'dsh', { 模型: 'deepseek-flash', 思考: 'high' })
    expect(readBrainSettings(other).dsh).toEqual({ 模型: 'deepseek-flash', 思考: 'high' })
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'deepseek-v4-pro', 思考: 'off' })
    expect(() => writeBrainSetting(dir, 'codex', { 模型: 'a b; rm' })).toThrow(/不认/)
    fs.writeFileSync(path.join(dir, '大脑设置.json'), '{坏的')
    expect(readBrainSettings(dir)).toEqual({})
    fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ claude: { 模型: 'gpt 5', 思考: 'high' }, dsh: { 模型: 'deepseek pro' } }))
    expect(readBrainSettings(dir)).toEqual({ claude: { 思考: 'high' } })
    // 以前存成「官方/型号」的 DeepSeek 官方模型：读出来是裸名字，和目录对得上；别家的照旧两段
    fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ dsh: { 模型: 'deepseek-official/deepseek-v4-flash' } }))
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'deepseek-v4-flash' })
    fs.writeFileSync(path.join(dir, '大脑设置.json'), JSON.stringify({ dsh: { 模型: 'baiduqianfan/deepseek-v4.1-flash-1017' } }))
    expect(readBrainSettings(dir).dsh).toEqual({ 模型: 'baiduqianfan/deepseek-v4.1-flash-1017' })
    // 设置文件是个链接：当没写，不顺着去读别处
    const outside = path.join(place.root, '别处.json')
    fs.writeFileSync(outside, JSON.stringify({ claude: { 模型: 'haiku' } }))
    fs.rmSync(path.join(dir, '大脑设置.json'))
    fs.symlinkSync(outside, path.join(dir, '大脑设置.json'))
    expect(readBrainSettings(dir)).toEqual({})
    // 临时文件只新建：同名的已经在（比如一个链接）就不写过去
    writeBrainSetting(dir, 'claude', { 模型: 'opus' })
    expect(readBrainSettings(dir).claude).toEqual({ 模型: 'opus' })
  })
})

describe('0.6b Claude 第三方模型的选择', () => {
  it('存「供应商/模型」；未知供应商、空段、多段、不安全名字都不收', () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '乙', goodConfig({}))
    writeBrainSetting(dir, 'claude', { 模型: 'deepseek/deepseek-flash' })
    writeBrainSetting(dir, 'claude', { 模型: 'zhipu-coding/glm-5.3' })
    expect(readBrainSettings(dir).claude?.模型).toBe('zhipu-coding/glm-5.3')
    writeBrainSetting(dir, 'claude', { 模型: 'sonnet' })
    expect(readBrainSettings(dir).claude?.模型).toBe('sonnet')
    for (const 模型 of ['unknown/x', 'deepseek/', '/glm-5.3', 'deepseek/a/b', 'deepseek/a b', 'deepseek/../x']) {
      expect(() => writeBrainSetting(dir, 'claude', { 模型 })).toThrow(/不认/)
    }
  })
})
