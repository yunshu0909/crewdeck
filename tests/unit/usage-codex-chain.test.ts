import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempPlace } from './helpers'
import { emptyState } from '../../src/main/usage/day'
import { discoverCodex } from '../../src/main/usage/codex'
import type { LedgerEntry } from '../../src/main/usage/types'

const A = 'aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa'
const B = 'bbbbbbbb-2222-2222-2222-bbbbbbbbbbbb'
const C = 'cccccccc-3333-3333-3333-cccccccccccc'
const D = 'dddddddd-4444-4444-4444-dddddddddddd'
const Z = 'eeeeeeee-5555-5555-5555-eeeeeeeeeeee'

const ledgerEntry = (session: string): LedgerEntry => ({
  时间: '2026-12-02T10:00:00+08:00',
  员工: 'emp1',
  员工身份: 'id-甲',
  名字: '甲',
  大脑: 'codex',
  会话号: session,
  来路: '主对话'
})

function sessionFile(root: string, name: string, payload: Record<string, unknown>): void {
  const file = path.join(root, 'sessions', '2026', '12', '02', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ timestamp: '2026-12-02T10:00:00+08:00', type: 'session_meta', payload }) + '\n')
}

describe('Codex 多层分叉归属（不动点）', () => {
  it('子会话排在父会话前面、中间夹着续写副本时，每一层都归到员工', () => {
    const root = tempPlace().state
    // 目录里按名字排：最深的子会话最先被扫到，续写副本排在它父会话后面，每轮只能多认一层。
    sessionFile(root, `rollout-1-${D}.jsonl`, { id: D, forked_from_id: C })
    sessionFile(root, `rollout-2-${C}.jsonl`, { id: C, forked_from_id: B })
    sessionFile(root, `rollout-3-${B}.jsonl`, { id: B, forked_from_id: A })
    // 续写副本：文件名带「父_子」两个会话号，session_meta.id 就是父（B）。
    sessionFile(root, `rollout-4-${B}_${Z}.jsonl`, { id: B })
    sessionFile(root, `rollout-5-${A}.jsonl`, { id: A })

    const found = discoverCodex(root, [ledgerEntry(A)], emptyState())

    expect([...found.在].sort()).toEqual([A, B, C, D].sort())
    const byFile = new Map(found.文件.map((f) => [path.basename(f.文件), f]))
    expect(byFile.get(`rollout-5-${A}.jsonl`)).toMatchObject({ 会话号: A, 层级: 1, 员工: 'emp1' })
    expect(byFile.get(`rollout-3-${B}.jsonl`)).toMatchObject({ 会话号: B, 层级: 2, 上一层: A, 员工: 'emp1' })
    expect(byFile.get(`rollout-4-${B}_${Z}.jsonl`)).toMatchObject({ 会话号: B, 层级: 2, 员工: 'emp1' })
    expect(byFile.get(`rollout-2-${C}.jsonl`)).toMatchObject({ 会话号: C, 层级: 3, 上一层: B, 员工: 'emp1' })
    expect(byFile.get(`rollout-1-${D}.jsonl`)).toMatchObject({ 会话号: D, 层级: 4, 上一层: C, 员工: 'emp1' })
  })

  it('只有文件名线索的子会话也逐层接上，续写副本不另算一个会话', () => {
    const root = tempPlace().state
    // C 没有 forked_from_id，只靠文件名「B_C」认父；续写副本「B_Z」的 id 仍是 B。
    sessionFile(root, `rollout-1-${B}_${C}.jsonl`, { id: C })
    sessionFile(root, `rollout-2-${B}_${Z}.jsonl`, { id: B })
    sessionFile(root, `rollout-3-${B}.jsonl`, { id: B, forked_from_id: A })

    const found = discoverCodex(root, [ledgerEntry(A)], emptyState())

    expect([...found.在].sort()).toEqual([B, C].sort())
    const byFile = new Map(found.文件.map((f) => [path.basename(f.文件), f]))
    expect(byFile.get(`rollout-2-${B}_${Z}.jsonl`)).toMatchObject({ 会话号: B, 层级: 2 })
    expect(byFile.get(`rollout-1-${B}_${C}.jsonl`)).toMatchObject({ 会话号: C, 层级: 3, 上一层: B })
  })
})
