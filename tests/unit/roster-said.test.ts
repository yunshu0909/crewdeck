import { expect, test } from 'vitest'
import type { Ask } from '../../src/main/roster/post'
import { full, notAsked, type Office, type Person } from '../../src/main/roster/said'

// #168 总管要办的事，动到的人和部门得是老板这几句里提过的。要不要办由总管听：分部门能撤销，删员工只出卡、老板点了才删。

const people = (...list: [string, string?][]): Person[] => list.map(([名字, id]) => ({ 名字, id: id ?? `${名字}文件夹` }))
const office: Office = { 员工: people(...['小乙', '小丙', '小丁', '文案助手', '文案助手2.0', '线索', '线索侦探', 'Dr. Who', '问什么？', '运营部'].map((n): [string] => [n])), 部门: ['运营', '运营二组', '财务部', '内容'] }
const run = (ask: Ask, 名: string[], 话: string, 前: string[] = [], at = office) => notAsked(ask, 名.map(n => at.员工.find(p => p.名字 === n || full(p) === n)!), { 话, 前 }, at)
const del = (谁: string[], 话: string, 前?: string[], at?: Office) => run({ 操作: '删除', 谁 }, 谁, 话, 前, at)
const move = (谁: string[], 话: string, 前?: string[], at?: Office) => run({ 操作: '分部门', 改: 谁.map(x => ({ 谁: x, 到: '内容' })) }, 谁, 话, 前, at)

// 前 18 次审核里被误拦过的说法：直接说、总管问过回「可以」都办得成；没提过的人夹带不进来。
test.each(['把小乙删了', '小乙不要了，删了吧', '小乙这个没什么用，删掉', '小丙别删把小乙删了', '小丙先别动 把小乙删了', '小乙和小丁都删了，小丙留着', '把 小乙 删了', '小乙（小乙文件夹）删掉',
  '把小乙调到内容', '小乙不去运营了，去内容', '小乙不转到运营了改去内容', '小乙先别去了 调到内容', '小乙不去运营了，跟着小丁去内容', '小乙不去运营了\n去内容', '小乙别跟着小丙走了，你看着安排一下', '小丙不动 小乙去内容', '小乙、小丙分别放到运营、内容'])('提过小乙：「%s」分部门、删员工都办，没提过的夹带不进来', 话 => {
  for (const go of [move, del]) for (const [says, 前] of [[话, []], ['可以', ['随便聊聊', `${话}，可以吗？`]]] as [string, string[]][]) {
    expect(go(['小乙'], says, 前)).toBeUndefined()
    for (const 谁 of [['小乙', '文案助手'], ['文案助手']]) expect(go(谁, says, 前)).toMatch(/没提到「文案助手」.*他回了再办/)
  }
})
test('一个名字是另一个开头的、带标点的、大小写不同的：照完整的名字认', () => {
  for (const [话, yes, no] of [['把线索侦探删了', '线索侦探', '线索'], ['把文案助手2.0删了', '文案助手2.0', '文案助手'], ['把文案助手删了', '文案助手', '文案助手2.0'], ['把 dr. who 删了', 'Dr. Who', '线索'], ['把问什么？删了', '问什么？', '线索']] as const) {
    expect(del([yes], 话), 话).toBeUndefined()
    expect(del([no], 话), 话).toMatch(/没提到/)
  }
  const at = { 员工: people(['Leo', '一号'], ['文案助手', 'leo']), 部门: [] } // 两位都对得上「leo」：都算提过，卡上写清是谁
  for (const 谁 of ['Leo', '文案助手']) expect(del([谁], '把 Leo 删了', [], at)).toBeUndefined()
})
test('说一批人的能办；不相干的话、没提过的人不办', () => {
  for (const 话 of ['没分部门的你看着分一下', '帮我分一下部门吧', '这几个人你帮我归归类', '写东西的那两位放一块儿吧', '都重新分', '小乙去运营，剩下的去内容', '所有人都放内容']) expect(move(['小乙', '文案助手'], 话), 话).toBeUndefined()
  for (const 话 of ['半年没找过的都删了', '除了小丙其他都删了', '没分部门的都不要了', '那三位都删了']) expect(del(['小乙', '文案助手'], 话), 话).toBeUndefined()
  for (const 话 of ['今天天气怎么样', '看看这个网页', '把线索侦探调到内容', '线索侦探去内容，其他人别动', '线索侦探去内容，其他人保持原样', '每天汇报进度', '重新发一下昨天的文件', '大家好', '给我三个方案', '把所有文件整理一下', '每个项目写一段简介', '可以', '']) for (const go of [move, del]) expect(go(['线索'], 话), 话).toMatch(/他回了再办/)
  expect(move(['小乙'], '把它也挪过去', ['小丙去内容', '小乙要不要一起去？'])).toBeUndefined()
})
test('改部门名、删部门：提过这个部门才办；建空部门、找回、招人不在这儿核对', () => {
  const drop = (部门: string, 话: string, 前: string[] = []) => run({ 操作: '删部门', 部门 }, [], 话, 前)
  for (const 话 of ['财务这个部门不要了', '把财务部撤了', '把 财务 部门删掉']) expect(drop('财务部', 话), 话).toBeUndefined()
  expect(drop('财务部', '可以', ['要撤掉财务吗？'])).toBeUndefined()
  expect(run({ 操作: '改部门名', 部门: '财务部', 改成: '账房' }, [], '财务改名叫账房')).toBeUndefined()
  expect(drop('财务部', '把运营撤了')).toMatch(/没提到「财务部」/)
  expect(drop('运营', '把运营二组撤了')).toMatch(/没提到「运营」/)
  expect(drop('运营二组', '把运营二组撤了')).toBeUndefined()
  for (const a of [{ 操作: '建部门', 部门: ['读书'] }, { 操作: '找回', 谁: ['小乙'] }, { 操作: '招人放部门', 草稿: '小乙', 部门: '读书' }] as Ask[]) expect(run(a, [], '你好')).toBeUndefined()
})
