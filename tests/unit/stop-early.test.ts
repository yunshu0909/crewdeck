import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { DshBrain, dshPatch } from '../../src/main/brains/dsh'
import { acceptGuard } from '../../src/main/employees/guard'
import { Relay } from '../../src/main/relay'
import { fakeEnv, until } from './brain-helpers'
import { goodConfig, tempPlace, writeEmployee } from './helpers'

// #52（fixes F4 偶发挂）：DeepSeek 收到这句、还没开始这一轮时就点了停下，停下不能被吞掉，要回到空闲。
// 产品自己的「到点关掉大脑」调到 60 秒，排除兜底；假程序把「收到到开始」拉长到 400 毫秒，好稳稳落在这段里。

const FAKE_DSH = fileURLToPath(new URL('../fakes/fake-dsh.mjs', import.meta.url))
let relay: Relay | undefined
afterEach(() => relay?.shutdown())

it('DeepSeek 刚收到这句、还没开始就点停下：几秒内回到空闲，不等到点关掉大脑', async () => {
  const place = tempPlace()
  const f = fakeEnv({ FAKE_DSH_PROMPT_DELAY: '400' })
  const creds = path.join(f.mark, '..', 'creds.yaml')
  fs.writeFileSync(creds, 'x')
  const patch = path.join(f.mark, '..', 'p.yml')
  fs.writeFileSync(patch, dshPatch(creds))
  fs.mkdirSync(path.join(place.root, '项目'), { recursive: true })
  writeEmployee(place.root, '甲', goodConfig({ 名字: '甲员工', 主脑: 'dsh', 工作目录: '{根}/项目' }), '我是甲')
  acceptGuard(place, '甲')
  relay = new Relay(place, () => new DshBrain(FAKE_DSH, f.env, { home: path.join(f.mark, '..', 'h'), patch, credentials: creds }), () => undefined, { stopTimeoutMs: 60000 })
  await relay.send('甲', '沉默')
  await until(() => f.read().some((l) => l.类 === '一轮' && String(l.内容).endsWith('沉默')))
  await relay.stop('甲')
  await until(() => relay!.status('甲') === '空闲', 3000)
  expect(f.read().some((l) => l.类 === '停下')).toBe(true)
}, 20000)
