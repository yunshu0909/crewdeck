import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { CodexBrain } from '../../src/main/brains/codex'
import { appendEntry, readLog } from '../../src/main/conversation/log'
import { acceptGuard } from '../../src/main/employees/guard'
import { employeeIdentity } from '../../src/main/brains/current'
import { rootKey } from '../../src/main/paths'
import { Relay } from '../../src/main/relay'
import { FAKE_CODEX, fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

it('R3/R4/R5 两个开着的分身各自发话，下一轮用上另一位的新记忆', async () => {
  const place = tempPlace()
  const owner = writeEmployee(place.root, '研发', goodConfig({ 工作目录: '{根}/项目' }), '我是演练用的研发员工')
  fs.mkdirSync(path.join(place.root, '项目'))
  acceptGuard(place, '研发')
  const clones = [2, 3].map((number) => {
    const uuid = crypto.randomUUID()
    const dir = path.join(owner, '分身', uuid)
    fs.mkdirSync(dir, { recursive: true })
    appendEntry(dir, '标记', '从「研发」开出来的分身 · 记忆、做事方法和本人是同一份')
    return { uuid, dir, number, opened: new Date().toISOString(), identity: employeeIdentity(dir) }
  })
  const key = crypto.createHash('sha256').update(rootKey(place)).digest('hex')
  const roster = path.join(place.state, '分身', key + '.json')
  fs.mkdirSync(path.dirname(roster), { recursive: true })
  fs.writeFileSync(roster, JSON.stringify({
    version: 1,
    owners: {
      研发: { identity: employeeIdentity(owner), clones: clones.map(({ uuid, number, opened, identity }) => ({ uuid, number, opened, identity })) }
    }
  }))
  const [first, second] = clones.map(({ uuid }) => '.clone-' + uuid) as [string, string]
  const fake = fakeEnv({ FAKE_LONG_PAGE: path.join(owner, '记忆/长期要记的.md') })
  const relay = new Relay(place, () => new CodexBrain(FAKE_CODEX, fake.env), () => undefined)
  try {
    const sent = await Promise.allSettled([relay.send(first, '甲的第一句'), relay.send(second, '乙的第一句')])
    expect(sent.map((item) => item.status)).toEqual(['fulfilled', 'fulfilled'])
    await until(() => clones.every(({ dir }) => readLog(dir).entries.some((entry) => entry.内容 === '结束')))
    await relay.send(first, '演练写偏好')
    await until(() => readLog(clones[0]!.dir).entries.filter((entry) => entry.内容 === '结束').length === 2)
    await relay.send(second, '刚才记下的是什么？')
    await until(() => readLog(clones[1]!.dir).entries.filter((entry) => entry.内容 === '结束').length === 2)
    const turns = fake.read().filter((item) => item.类 === '一轮')
    expect(JSON.stringify(turns.at(-1))).toContain('老板喜欢短句')
    expect(readLog(clones[1]!.dir).entries.filter((entry) => entry.类 === '你').map((entry) => entry.内容))
      .toEqual(['乙的第一句', '刚才记下的是什么？'])
    expect(readLog(owner).entries).toEqual([])
    expect(fs.readFileSync(path.join(owner, '记忆', '长期要记的.md'), 'utf8')).toContain('老板喜欢短句')
  } finally {
    relay.shutdown()
  }
})
