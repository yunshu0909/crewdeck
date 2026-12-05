import fs from 'node:fs'

import path from 'node:path'
import { expect, it } from 'vitest'
import { currentBrain, setCurrentBrain } from '../../src/main/brains/current'
import { closeClone, findClone, interruptedRemovals, markOwnerRemoval } from '../../src/main/clones/store'
import { acceptGuard } from '../../src/main/employees/guard'
import { readBrainSettings, writeBrainSetting } from '../../src/main/employees/brain-settings'
import { isMoved } from '../../src/main/employees/moved'
import { assertUsable, detail, list, openClone } from '../../src/main/service'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

it('A1/A3/R1/R2 开出时照本人，关闭后保留历史并复用最小显示号', () => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '研发', goodConfig())
  acceptGuard(place, '研发')
  setCurrentBrain(place.state, dir, 'claude')
  writeBrainSetting(dir, 'claude', { 模型: 'opus', 思考: 'high' })
  const first = findClone(place, openClone(place, '研发'))
  const second = findClone(place, openClone(place, '研发'))
  expect([first.number, second.number]).toEqual([2, 3])
  expect(currentBrain(place.state, first.dir, assertUsable(place, first.id).config!)).toBe('claude')
  expect(readBrainSettings(first.dir)).toEqual(readBrainSettings(dir))
  writeBrainSetting(first.dir, 'claude', { 模型: 'sonnet' })
  expect(readBrainSettings(dir).claude?.模型).toBe('opus')
  expect(isMoved(place.state, first.dir)).toBe(false)
  expect(detail(place, first.id).文件夹).toBe(dir)
  expect(assertUsable(place, first.id).clone?.ownerDir).toBe(dir)
  expect(() => openClone(place, first.id)).toThrow('只能从本人开分身')
  closeClone(place, first)
  const next = findClone(place, openClone(place, '研发'))
  expect(next.number).toBe(2)
  expect(next.dir).not.toBe(first.dir)
  expect(list(place).map((row) => row.id)).toEqual(['研发', next.id, second.id])
  expect(() => findClone(place, first.id)).toThrow('已经关掉了')
  expect(path.dirname(first.dir)).toBe(fs.realpathSync(path.join(next.ownerDir, '分身')))
})

it('A4 只回收明确提交过删除意图且原目录确实消失的员工', () => {
  const place = tempPlace()
  const owner = writeEmployee(place.root, '研发', goodConfig())
  acceptGuard(place, '研发')
  const id = openClone(place, '研发')
  const moved = path.join(place.root, '临时挪开')
  fs.renameSync(owner, moved)
  expect(interruptedRemovals(place)).toEqual([])
  fs.renameSync(moved, owner)
  expect(findClone(place, id).ownerId).toBe('研发')
  markOwnerRemoval(place, '研发', owner)
  expect(interruptedRemovals(place)).toEqual([])
  fs.renameSync(owner, moved)
  expect(interruptedRemovals(place).map((removal) => removal.clones.map((clone) => clone.id))).toEqual([[id]])
})
