import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { employeeIdentity } from '../../src/main/brains/current'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { readLedger } from '../../src/main/usage/ledger'
import { FAKE_CODEX, fakeEnv } from './brain-helpers'
import { goodConfig, tempPlace, tempRoot, writeEmployee } from './helpers'

// 回执（#54，首审意见 2）：员工送审完、下次扫库前就被删掉，回执不能因为它不在名册里而永远没人读。

let relay: Relay | undefined
afterEach(() => relay?.shutdown())

describe('删除员工前补记回执', () => {
  it('删除时把这位员工回执目录里的会话记进会话账，归它名下，回执删掉', async () => {
    const place = tempPlace()
    const dir = writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 工作目录: '{根}/项目' }))
    acceptGuard(place, '甲')
    fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
    const identity = employeeIdentity(dir)
    const receipts = path.join(place.state, '用量', '回执', crypto.createHash('sha256').update(identity).digest('hex').slice(0, 16))
    fs.mkdirSync(receipts, { recursive: true })
    const id = '6f1c2b8e-1111-4a2b-9c3d-0123456789ab'
    const file = path.join(receipts, `claude-${id}.json`)
    fs.writeFileSync(file, JSON.stringify({ 大脑: 'claude', 会话号: id, 时间: new Date().toISOString() }))
    const trashDir = tempRoot()
    const f = fakeEnv()
    relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, f.env), () => undefined, {
      trash: async (d: string) => fs.renameSync(d, path.join(trashDir, path.basename(d)))
    })
    await relay.remove('甲')
    expect(fs.existsSync(dir)).toBe(false)
    const ledger = readLedger(place)
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ 员工: '甲', 名字: '甲员工', 员工身份: identity, 大脑: 'claude', 会话号: id, 来路: '另起命令行' })
    expect(fs.existsSync(file)).toBe(false)
  })
})
