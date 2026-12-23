import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { officialDraft } from '../../src/main/handoff/official'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AgyBrain } from '../../src/main/brains/agy'
import { ClaudeBrain } from '../../src/main/brains/claude'
import { DshBrain } from '../../src/main/brains/dsh'
import { execFileSync } from 'node:child_process'
import { CodexBrain } from '../../src/main/brains/codex'
import { BrainPids } from '../../src/main/brains/pids'
import { changedInstructionNotice } from '../../src/main/brains/instructions'
import { separateTurn } from '../../src/main/memory/first-page'
import type { Brain, BrainEvent } from '../../src/main/brains/types'
import { closeClone, openClone } from '../../src/main/clones/store'
import { appendEntry } from '../../src/main/conversation/log'
import { writeBrainSetting } from '../../src/main/employees/brain-settings'
import { acceptGuard } from '../../src/main/employees/guard'
import { readEmployee } from '../../src/main/employees/store'
import { Relay } from '../../src/main/relay'
import { fakeEnv } from './brain-helpers'
import { goodConfig, REPO, tempPlace, writeEmployee } from './helpers'

const at = (day: number, hour = 3, min = 0) => new Date(2026, 11, day, hour, min)
const body = '# 2026-12-18　演练交付\n## 今天做完的\n- 已核实'
let relay: Relay
afterEach(async () => { await relay?.shutdown(); vi.restoreAllMocks() })

function setup() {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 工作目录: '{根}/项目' }), '不能带过去的身份')
  acceptGuard(place, '甲')
  const page = path.join(dir, '记忆/长期要记的.md')
  fs.writeFileSync(page, '### 老板的规矩和偏好\n- **规矩**：先说结果\n')
  const folder = path.join(dir, '记忆/日报')
  const draft = vi.fn<NonNullable<Brain['draftHandoff']>>(async () => body)
  const starts: string[] = []
  const close = vi.fn()
  const launch = () => relay = new Relay(place, (_, id) => ({
    id, draftHandoff: draft, close, onEvent() {}, answer() {}, async interrupt() {},
    async open() { return { 脑: id, 程序: 'fake', 版本: 'test', 登录: '已登录', 计费: '不知道' } },
    async start(o) { starts.push(o.instructions); return { sessionId: 'test', resumed: false } },
    async send() { return { turnId: '1' } }
  }), () => {}, { trash: async folder => fs.renameSync(folder, path.join(place.root, '废纸篓')) })
  launch()
  const tick = (day: number, hour = 3, min = 0) => relay.daily.tick(at(day, hour, min))
  const toggle = (on = true, now = at(18, 8)) => relay.daily.profile('甲', now, on)
  const routine = (day: number) => appendEntry(dir, '你', '催办', at(day, 11), { 例行任务: { 事: '催办' } })
  return { dir, folder, page, draft, place, close, starts, launch, tick, toggle, routine }
}

it('测-09 默认关，启用只从当期开始，3 点边界、例行任务和无人说话的空日', async () => {
  const s = setup()
  appendEntry(s.dir, '你', '已过期', at(17, 18))
  await s.tick(18)
  expect(s.draft).not.toHaveBeenCalled()
  s.toggle()
  appendEntry(s.dir, '你', '刚开工', at(18))
  s.routine(18)
  appendEntry(s.dir, '过程', { 种类: '进度', 标题: '核对中' }, at(18, 15))
  appendEntry(s.dir, '过程', { 种类: '命令', 标题: '内部步骤' }, at(18, 15))
  appendEntry(s.dir, '员工', '凌晨回复', at(19, 1, 27))
  appendEntry(s.dir, '标记', '结束', at(19, 1, 28))
  appendEntry(s.dir, '你', '下一天', at(19))
  await s.tick(19, 2, 59)
  expect(s.draft).not.toHaveBeenCalled()
  await Promise.all([s.tick(19), s.tick(19)])
  await s.tick(19, 9)
  expect(s.draft).toHaveBeenCalledTimes(1)
  const prompt = s.draft.mock.calls[0]![0]
  for (const word of ['老板', '刚开工', '例行任务', '催办', '进度', '核对中', '凌晨回复', '先说结果', '不写帮手和模型']) expect(prompt).toContain(word)
  expect(prompt).not.toMatch(/内部步骤|已过期|下一天|不能带过去的身份/)
  expect(fs.readdirSync(s.folder)).toEqual(['2026-12-18.md'])
  await s.tick(20)
  expect(s.draft.mock.calls[1]![0]).toContain('下一天')
  s.routine(20)
  appendEntry(s.dir, '过程', { 种类: '进度', 标题: '到点' }, at(20, 15))
  await s.tick(21)
  await s.tick(22)
  expect(s.draft).toHaveBeenCalledTimes(2)
})

it('测-10 周一重开只补周五，已关分身也算。跨日限用整轮、打码、选定模型', async () => {
  const s = setup()
  s.toggle(true, at(16, 10))
  writeBrainSetting(s.dir, 'codex', { 模型: 'gpt-5', 思考: 'high' })
  appendEntry(s.dir, '你', '周四旧事', at(17, 12))
  const c = openClone(s.place, readEmployee('甲', s.dir))
  appendEntry(c.dir, '你', '周五交付', at(18, 18))
  appendEntry(c.dir, '标记', '结束', at(18, 19))
  appendEntry(c.dir, '你', '不许记录这个讨论', at(19, 2))
  appendEntry(c.dir, '员工', '不应出现', at(19, 4))
  appendEntry(c.dir, '标记', '结束', at(19, 5))
  closeClone(s.place, c)
  s.routine(20)
  await relay.shutdown()
  s.launch()
  await s.tick(21, 9)
  await relay.shutdown()
  s.launch()
  await s.tick(21, 12)
  expect(fs.readdirSync(s.folder)).toEqual(['2026-12-18.md'])
  expect(s.draft).toHaveBeenCalledTimes(1)
  const [prompt, request] = s.draft.mock.calls[0]!
  expect(prompt).toContain('周五交付')
  expect(prompt).not.toMatch(/周四旧事|这个讨论|不应出现|催办/)
  expect(request.setting).toEqual({ 模型: 'gpt-5', 思考: 'high' })
  expect(request.session).toBeUndefined()
})

it('测-11 写日报和开场只读最近三份，关闭不再带、不删，换人不继承', async () => {
  const s = setup()
  s.toggle()
  fs.mkdirSync(s.folder)
  for (let i = 14; i <= 17; i++) fs.writeFileSync(path.join(s.folder, '2026-12-' + i + '.md'), '# 存档第' + i + '份')
  fs.writeFileSync(path.join(s.dir, '对话/0001.jsonl'), JSON.stringify({
    序号: 1, 类: '你', 时间: at(18, 14).toISOString(), 内容: '演练 password=DemoOnly473'
  }) + '\n')
  const page = fs.readFileSync(s.page, 'utf8')
  await s.tick(19)
  const prompt = s.draft.mock.calls[0]![0]
  expect(prompt).toContain('［已打码］')
  expect(prompt).not.toMatch(/DemoOnly473|存档第14份/)
  expect(prompt).toContain('存档第15份')
  expect(fs.readFileSync(s.page, 'utf8')).toBe(page)
  await relay.send('甲', '继续')
  expect(s.starts[0]).toMatch(/先说结果[\s\S]*演练交付/)
  expect(s.starts[0]).toContain('存档第16份')
  expect(s.starts[0]).not.toContain('存档第15份')
  await relay.shutdown()
  s.launch()
  s.toggle(false)
  await relay.send('甲', '继续')
  expect(s.starts[1]).not.toContain('演练交付')
  expect(fs.readdirSync(s.folder)).toHaveLength(5)
  await relay.shutdown()
  s.launch()
  s.toggle(true, at(19, 12))
  fs.renameSync(s.dir, s.dir + '旧')
  writeEmployee(s.place.root, '甲', goodConfig())
  expect(relay.daily.profile('甲', at(20)).开着).toBe(false)
})

it('日-02/03 失败不落半份，重开先重试被打断那天，再写下一天', async () => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '第一天', at(18, 13))
  appendEntry(s.dir, '你', '第二天', at(19, 13))
  s.draft.mockResolvedValueOnce(undefined)
  const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
  await s.tick(19)
  expect(warn).toHaveBeenCalled()
  expect(relay.daily.activity('甲')).toBeUndefined()
  expect(fs.existsSync(s.folder) && fs.readdirSync(s.folder).length).toBeFalsy()
  await relay.shutdown()
  s.launch()
  await s.tick(20, 9)
  expect(s.draft.mock.calls[1]![0]).toContain('第一天')
  await s.tick(20, 10)
  expect(fs.readdirSync(s.folder).sort()).toEqual(['2026-12-18.md', '2026-12-19.md'])
})

it.each(['关开关', '退出', '删除'])('日-02 %s 中止独立会话，清掉托盘，不落盘', async how => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '工作', at(18, 12))
  s.draft.mockImplementation(async (_, { signal }) => new Promise(resolve => {
    signal!.addEventListener('abort', () => resolve(body))
  }))
  const pending = s.tick(19, 9)
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalled())
  expect(relay.daily.activity('甲')?.补写).toBe(true)
  if (how === '关开关') s.toggle(false)
  if (how === '退出') await relay.shutdown()
  if (how === '删除') await relay.remove('甲')
  await pending
  expect(s.close).toHaveBeenCalled()
  expect(relay.daily.activity('甲')).toBeUndefined()
  expect(fs.existsSync(path.join(s.folder, '2026-12-18.md'))).toBe(false)
})

it('日-02 员工目录或日报目录换成链接不写也不读，原件不覆盖', async () => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '交付', at(18, 16))
  const other = path.join(s.place.root, '外部')
  fs.mkdirSync(other)
  fs.symlinkSync(other, s.folder)
  const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
  await s.tick(19)
  expect(fs.readdirSync(other)).toEqual([])
  fs.unlinkSync(s.folder)
  fs.renameSync(s.dir, s.dir + '旧')
  fs.symlinkSync(s.dir + '旧', s.dir)
  await s.tick(19, 10)
  expect(s.draft).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalled()
  fs.unlinkSync(s.dir)
  fs.renameSync(s.dir + '旧', s.dir)
  fs.mkdirSync(s.folder)
  const file = path.join(s.folder, '2026-12-18.md')
  s.draft.mockImplementationOnce(async () => { fs.writeFileSync(file, '先到的原件'); return body })
  await s.tick(19, 11)
  expect(fs.readFileSync(file, 'utf8')).toBe('先到的原件')
})

it('日-04 原话被限制后重试，送达回执所在的轮次也不导出', async () => {
  const s = setup()
  s.toggle()
  const question = appendEntry(s.dir, '你', '不许记录这份讨论', at(18, 11))
  appendEntry(s.dir, '标记', '被打断', at(18, 11))
  appendEntry(s.dir, '标记', '开始', at(18, 12))
  appendEntry(s.dir, '过程', { 种类: '进度', 标题: '重试详情' }, at(18, 12))
  appendEntry(s.dir, '标记', '重试已送达 #' + question.序号, at(18, 12))
  appendEntry(s.dir, '员工', '限用回复', at(18, 12))
  appendEntry(s.dir, '标记', '结束', at(18, 12))
  appendEntry(s.dir, '你', '普通需求', at(18, 13))
  await s.tick(19)
  const prompt = s.draft.mock.calls[0]![0]
  expect(prompt).toContain('普通需求')
  expect(prompt).not.toMatch(/这份讨论|重试详情|限用回复/)
})

it('没发给大脑的话不进日报素材；重试送达后，写在送达的那一轮', async () => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '普通需求', at(18, 10))
  const drop = (text: string, hour: number, mark: string) => {
    const said = appendEntry(s.dir, '你', text, at(18, hour))
    for (const m of ['开始', mark, '结束']) appendEntry(s.dir, '标记', m, at(18, hour))
    return said
  }
  drop('取消的需求', 11, '你停下了（还没发给大脑）')
  const said = drop('没接上的需求', 12, '大脑没接上：没登录')
  for (const m of ['开始', '重试已送达 #' + said.序号]) appendEntry(s.dir, '标记', m, at(18, 13))
  appendEntry(s.dir, '员工', '收到', at(18, 13))
  appendEntry(s.dir, '标记', '结束', at(18, 13))
  await s.tick(19)
  const prompt = s.draft.mock.calls[0]![0]
  expect(prompt).toContain('普通需求')
  expect(prompt).not.toContain('取消的需求')
  expect(prompt.split('没接上的需求')).toHaveLength(2)
})

it.each([['换了个选项', '浅蓝'], ['还选原来那个', '大红']])('同一道题第一次没答成，%s再答：日报里只有答成的那一句', async (_how, next) => {
  const s = setup()
  s.toggle()
  const asked = appendEntry(s.dir, '员工', '船帆用什么颜色', at(18, 10), { 选择: [{ 标题: '船帆用什么颜色', 选项: ['大红', '浅蓝'] }] })
  const pick = (text: string, hour: number, ...marks: string[]) => {
    appendEntry(s.dir, '你', text, at(18, hour), { 答题: asked.序号 })
    for (const m of ['开始', ...marks, '结束']) appendEntry(s.dir, '标记', m, at(18, hour))
  }
  pick('大红', 11, '你停下了（还没发给大脑）')
  pick(next, 12, '答了题 #' + asked.序号)
  await s.tick(19)
  const said = s.draft.mock.calls[0]![0].split('\n').filter((l) => / 老板] /.test(l))
  expect(said).toEqual([expect.stringContaining('12:00 老板] ' + next)])
})

it('日-01/02 两人开关互不干扰，资料列表按日期展开，关闭后拒绝旧请求', async () => {
  const s = setup()
  const other = writeEmployee(s.place.root, '乙', goodConfig())
  acceptGuard(s.place, '乙')
  appendEntry(other, '你', '乙的事', at(18, 16))
  appendEntry(s.dir, '你', '甲的事', at(18, 16))
  s.toggle()
  expect(relay.daily.profile('乙', at(18, 12)).开着).toBe(false)
  await s.tick(19)
  expect(s.draft).toHaveBeenCalledTimes(1)
  expect(s.draft.mock.calls[0]![0]).not.toContain('乙的事')
  for (let i = 10; i <= 17; i++) fs.writeFileSync(path.join(s.folder, '2026-12-' + i + '.md'), '# 第' + i + '天')
  const list = relay.daily.profile('甲', at(19))
  expect(list.总数).toBe(9)
  expect(list.日报[0]).toEqual({ 日期: '2026-12-18', 标题: '演练交付' })
  expect(list.日报).toHaveLength(5)
  expect(relay.daily.profile('甲', at(19), undefined, true).日报.at(-1)?.日期).toBe('2026-12-10')
  expect(() => relay.daily.read('甲', '../长期要记的')).toThrow()
  s.toggle(false)
  expect(() => relay.daily.read('甲', '2026-12-18')).toThrow()
  s.toggle(true, at(19, 6))
  expect(relay.daily.read('甲', '2026-12-18').trim()).toBe(body)
})

it.each(['dsh', 'agy', 'claude'] as const)('日-04 用 %s 的独立接头只发资料，不沿用工作目录或主对话', async kind => {
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: kind, 能换成: [] }), '身份里的额外材料')
  acceptGuard(place, '甲')
  appendEntry(dir, '你', '演练工作', at(18, 12))
  const draftLog = path.join(place.state, 'draft')
  const fake = fakeEnv({ FAKE_PROVIDER_DRAFT_LOG: draftLog, FAKE_HANDOFF_BODY: body })
  const program = path.join(REPO, 'tests/fakes/fake-' + (kind === 'claude' ? 'claude-provider' : kind) + '.mjs')
  const patch = path.join(place.state, 'patch.yml')
  const credentials = path.join(place.state, '模拟占位')
  fs.writeFileSync(credentials, '')
  relay = new Relay(place, (_, brain) => {
    expect(brain).toBe(kind)
    if (kind === 'claude') return new ClaudeBrain(program, fake.env)
    if (kind === 'agy') return new AgyBrain(program, fake.env, { usage: place.state, draftOnly: true })
    return new DshBrain(program, fake.env, { home: place.state, patch, credentials, draftOnly: true })
  }, () => {})
  relay.daily.profile('甲', at(18, 11), true)
  await relay.daily.tick(at(19))
  const rows = fake.read()
  if (kind === 'agy') expect(rows.find(row => row.类 === '环境')?.参数).toEqual(['acp'])
  if (kind === 'dsh') expect(fs.readFileSync(patch, 'utf8')).not.toContain('danger-full-access')
  const draft = kind === 'claude' ? JSON.parse(fs.readFileSync(draftLog, 'utf8')) : undefined
  const opened = rows.find(x => x.类 === '开会话')?.参数 as { cwd: string } | undefined
  const cwd = draft?.cwd ?? opened?.cwd ?? rows.find(x => x.类 === '新会话')?.目录
  expect(typeof cwd).toBe('string')
  expect(fs.existsSync(cwd)).toBe(false) // 临时会话目录已经清理
  const prompt = draft?.input ?? rows.find(x => x.类 === '一轮')?.内容
  expect(prompt).toContain('演练工作')
  expect(prompt).not.toContain('身份里的额外材料')
  expect(relay.daily.profile('甲', at(19)).日报[0]?.日期).toBe('2026-12-18')
})

it.each(['重试已送达 #1', '答了题 #35'])('日-04 %s 首次重试才限用，后续同回执的进度和回复仍不导出', async receipt => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '查合同', at(18, 9), receipt.startsWith('答') ? { 答题: 35 } : {})
  appendEntry(s.dir, '标记', '被打断', at(18, 9))
  appendEntry(s.dir, '标记', receipt, at(18, 10))
  appendEntry(s.dir, '员工', '不许记录这段结果：代号甲', at(18, 10))
  appendEntry(s.dir, '标记', '被打断', at(18, 10))
  appendEntry(s.dir, '过程', { 种类: '进度', 标题: '代号乙' }, at(18, 11))
  appendEntry(s.dir, '标记', receipt, at(18, 11))
  appendEntry(s.dir, '员工', '代号丙', at(18, 11))
  appendEntry(s.dir, '标记', '结束', at(18, 11))
  appendEntry(s.dir, '你', '照常导出', at(18, 12))
  await s.tick(19)
  expect(s.draft.mock.calls[0]![0]).toContain('照常导出')
  expect(s.draft.mock.calls[0]![0]).not.toContain('代号')
})

it.each([true, false])('测-09/10 例行任务的回复和重试不算开工，周五有工作 %s', async friday => {
  const s = setup()
  s.toggle()
  if (friday) {
    appendEntry(s.dir, '你', '周五交付', at(18, 12))
    appendEntry(s.dir, '标记', '结束', at(18, 13))
  }
  const q = s.routine(19)
  appendEntry(s.dir, '员工', '无新问题', at(19, 12))
  appendEntry(s.dir, '标记', '被打断', at(19, 12))
  appendEntry(s.dir, '员工', '到点检查结果', at(20, 12))
  appendEntry(s.dir, '标记', '重试已送达 #' + q.序号, at(20, 12))
  appendEntry(s.dir, '员工', '依旧无新问题', at(20, 12))
  appendEntry(s.dir, '标记', '结束', at(20, 12))
  await s.tick(21, 9)
  expect(relay.daily.profile('甲', at(21)).日报.map(r => r.日期)).toEqual(friday ? ['2026-12-18'] : [])
})

it('测-11 超长日报落盘、三份合计、开场和更新说明分别截短，保留三天的标题', async () => {
  const s = setup()
  s.toggle()
  fs.mkdirSync(s.folder)
  for (const n of [15, 16, 17]) fs.writeFileSync(path.join(s.folder, '2026-12-' + n + '.md'), '# 第' + n + '天\n' + '长'.repeat(100000))
  const opening = relay.daily.opening(s.dir)
  expect.soft(opening.length).toBeLessThanOrEqual(12000)
  expect.soft(opening.match(/已省略/g)?.length).toBe(3)
  for (const n of [15, 16, 17]) expect(opening).toContain('第' + n + '天')
  const notice = changedInstructionNotice({}, [{ 名: '最近的日报', 文: opening }])!
  expect.soft(notice.length).toBeLessThan(2200)
  expect.soft(notice.includes('已省略')).toBe(true)
  appendEntry(s.dir, '你', '准备日报', at(18, 15))
  s.draft.mockResolvedValueOnce(body + '🌙'.repeat(30000))
  await s.tick(19)
  const file = fs.readFileSync(path.join(s.folder, '2026-12-18.md'), 'utf8')
  expect.soft(s.draft.mock.calls[0]![0].length).toBeLessThan(16000)
  expect.soft(file.length).toBeLessThanOrEqual(12000)
  expect(file.includes('已省略') && !file.includes('�')).toBe(true)
})

it('日-04 多人长对话截断并标明，保留收工状态，限用判断先于截短', async () => {
  const s = setup()
  s.toggle()
  const c = openClone(s.place, readEmployee('甲', s.dir))
  appendEntry(s.dir, '你', '开工' + '长'.repeat(80000), at(18, 10))
  appendEntry(s.dir, '标记', '结束', at(18, 10))
  appendEntry(c.dir, '你', '不可见' + '长'.repeat(80000) + '不许记录', at(18, 12))
  appendEntry(c.dir, '标记', '结束', at(18, 12))
  appendEntry(c.dir, '员工', '结'.repeat(20000) + '最终交付', at(18, 23))
  await s.tick(19)
  const exported = s.draft.mock.calls[0]![0].split('2026-12-18 对话：').at(-1)!.trim()
  expect.soft(exported.length).toBeLessThanOrEqual(48000)
  expect(exported.includes('已省略') && exported.includes('最终交付') && !exported.includes('不可见')).toBe(true)
})

it('日-04 独立起草流超长即停止，整段返回也有上限', async () => {
  for (const stream of [false, true]) {
    let send!: (e: BrainEvent) => void
    const text = '长'.repeat(256001)
    const brain = {
      onEvent(cb: typeof send) { send = cb }, async open() {}, async start() {},
      async send() {
        if (stream) send({ t: 'delta', itemId: '1', text })
        send({ t: 'say', itemId: '1', text: stream ? '不应继续' : text })
        send({ t: 'turn-end', turnId: '1', 状态: '完成' })
      }
    } as unknown as Brain
    const reply = await separateTurn(brain, '.', {}, '', new AbortController().signal, () => {}, () => true, true)
    expect.soft(reply?.includes('已省略')).toBe(true)
    expect.soft(reply?.length).toBeLessThanOrEqual(256000)
  }
})

it('日-02 退出等独立会话收尾后再返回', async () => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '正在写', at(18, 12))
  s.draft.mockImplementation(async (_, { signal }) => new Promise(resolve => {
    signal!.addEventListener('abort', () => setTimeout(() => resolve(undefined), 80))
  }))
  const tick = s.tick(19)
  await vi.waitFor(() => expect(s.draft).toHaveBeenCalled())
  await relay.shutdown()
  expect.soft(relay.daily.activity('甲')).toBeUndefined()
  await tick
})

it.each(['dsh', 'agy', 'claude', 'codex', 'dsh配置', 'claude版本'] as const)('日-02 %s 还在启动时即登记，退出或重启回收整组进程', async mode => {
  const kind = mode === 'dsh配置' ? 'dsh' : mode === 'claude版本' ? 'claude' : mode
  const place = tempPlace()
  const dir = writeEmployee(place.root, '甲', goodConfig({ 主脑: kind, 能换成: [] }))
  acceptGuard(place, '甲')
  appendEntry(dir, '你', '工作', at(18, 12))
  if (mode === 'claude版本') writeBrainSetting(dir, kind, { 模型: 'deepseek/deepseek-flash' })
  const program = path.join(place.state, kind)
  const mark = path.join(place.state, '进程')
  // 刻意停在初始化回复之前。程序名沿用真实接头名，避免命中 fake-* 特判。
  fs.writeFileSync(program, `#!/bin/sh
case "$*" in auth*) exit 0;; *--dump-config*) ${mode === 'dsh配置' ? ':' : 'exit 0'};; esac
/bin/sleep 30 &
echo "$$ $!" > "$FAKE_MARK"
wait
`, { mode: 0o700 })
  const env = fakeEnv({ FAKE_MARK: mark }).env
  const patch = path.join(place.state, '覆盖.yml')
  const credentials = path.join(place.state, '模拟占位')
  fs.writeFileSync(credentials, '')
  relay = new Relay(place, () => {
    if (kind === 'codex') return new CodexBrain(program, env)
    if (kind === 'claude') return new ClaudeBrain(program, env)
    if (kind === 'agy') return new AgyBrain(program, env, { usage: place.state, draftOnly: true })
    return new DshBrain(program, env, { home: place.state, patch, credentials, draftOnly: true })
  }, () => {})
  relay.daily.profile('甲', at(18, 11), true)
  const tick = relay.daily.tick(at(19))
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  const table = new BrainPids(place.state)
  let group: number[] = []
  try {
    // DSH 先另起进程读配置。等到初始化卡住再触发退出，不把准备耗时算作退出耗时。
    await vi.waitFor(() => expect(fs.existsSync(mark)).toBe(true), { timeout: 5000 })
    group = fs.readFileSync(mark, 'utf8').trim().split(' ').map(Number)
    expect(group.every(alive)).toBe(true)
    expect.soft(table.entries('甲').map(r => r.pid)).toContain(group[0])
    if (kind === 'agy' || kind === 'dsh' || mode === 'claude版本') {
      const stopping = relay.shutdown()
      // 暂停 Node 事件循环，不让异步 exit 回调代替 close 同步清理。
      execFileSync('/bin/sleep', ['0.1'])
      expect.soft(alive(group[1]!)).toBe(false)
      await stopping
      expect.soft(group.some(alive)).toBe(false)
    } else {
      await table.killLeftovers()
      expect.soft(group.some(alive)).toBe(false)
    }
  } finally {
    for (const pid of group) if (alive(pid)) process.kill(pid, 'SIGKILL')
    await relay.shutdown()
    await tick
  }
  expect(group.some(alive)).toBe(false)
  expect(table.entries('甲')).toEqual([])
})

it('日-02 日报给慢模型五分钟，超时从失败时再等满五分钟，睡醒也不提前重发', async () => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '工作', at(18, 12))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ now: at(19), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    let ready!: () => void
    const writing = new Promise<void>(resolve => { ready = resolve })
    s.draft.mockImplementationOnce(async (_, { signal }) => new Promise(resolve => {
      signal!.addEventListener('abort', () => resolve(body))
      ready()
    }))
    const pending = s.tick(19)
    await writing
    await vi.advanceTimersByTimeAsync(299_999)
    expect.soft(relay.daily.activity('甲')).toBeDefined()
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(log).toHaveBeenCalled()
    expect(relay.daily.activity('甲')).toBeUndefined()
    expect(fs.existsSync(s.folder)).toBe(false)
    await s.tick(19, 3, 6)
    await relay.daily.tick(new Date(+at(19, 3, 10) - 1), true)
    expect.soft(s.draft).toHaveBeenCalledTimes(1)
    await s.tick(19, 3, 10)
    expect(s.draft).toHaveBeenCalledTimes(2)
    expect(fs.readdirSync(s.folder)).toEqual(['2026-12-18.md'])
  } finally { vi.useRealTimers() }
})

it.each(['codex', 'claude'] as const)('日-02 %s 日报能等过短交接稿的 85 秒', async kind => {
  const place = tempPlace()
  const program = path.join(place.state, kind)
  fs.writeFileSync(program, '#!/bin/sh\n/bin/sleep 20\n', { mode: 0o700 })
  const controller = new AbortController()
  const resolved = vi.fn()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const pending = officialDraft(kind, program, fakeEnv().env, '演练', {
    signal: controller.signal, cwd: place.root, setting: {}, daily: { record() {}, current: () => true }
  }).then(resolved)
  try {
    await vi.advanceTimersByTimeAsync(120_000)
    expect(resolved).not.toHaveBeenCalled()
  } finally {
    controller.abort()
    vi.useRealTimers()
    await pending
  }
})

it('日-02 普通失败以结束时间起算，重启仍等待，第三次失败后到次日 3 点再补', async () => {
  const s = setup()
  s.toggle()
  appendEntry(s.dir, '你', '待补的工作', at(18, 12))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers({ now: at(19), toFake: ['Date'] })
  try {
    s.draft.mockImplementationOnce(async () => { vi.setSystemTime(at(19, 3, 4)); return undefined })
    s.draft.mockResolvedValue(undefined)
    await s.tick(19)
    await s.tick(19, 3, 6)
    await relay.shutdown()
    s.launch()
    await s.tick(19, 3, 8)
    expect.soft(s.draft).toHaveBeenCalledTimes(1)
    await s.tick(19, 3, 9)
    await s.tick(19, 3, 14)
    expect.soft(s.draft).toHaveBeenCalledTimes(3)
    expect.soft(log.mock.calls.flat().join(' ')).toMatch(/3 次.*明天/)
    await s.tick(19, 4)
    await relay.shutdown()
    s.launch()
    await relay.daily.tick(at(19, 23), true)
    await s.tick(20, 2, 59)
    expect.soft(s.draft).toHaveBeenCalledTimes(3)
    s.draft.mockResolvedValue(body)
    await s.tick(20)
    expect(s.draft).toHaveBeenCalledTimes(4)
    expect(s.draft.mock.calls[3]![0]).toContain('待补的工作')
    expect(fs.readdirSync(s.folder)).toEqual(['2026-12-18.md'])
  } finally { vi.useRealTimers() }
})

it.each(['面板', '开场', '次日写作', '直接读全文'])('日-02/11 发布时强退，%s 能清掉遗留临时文件并恢复', async use => {
  const s = setup()
  s.toggle()
  fs.mkdirSync(s.folder)
  const tmp = () => path.join(s.folder, '.' + randomUUID() + '.tmp')
  const linked = tmp(), partial = tmp(), file = path.join(s.folder, '2026-12-17.md')
  fs.writeFileSync(linked, '# 2026-12-17　已交付的日报\n')
  fs.linkSync(linked, file)
  fs.writeFileSync(partial, '断电留下的半份')
  const other = path.join(s.folder, '.别的.tmp')
  fs.writeFileSync(other, '保留')
  const link = tmp()
  fs.symlinkSync(other, link)
  appendEntry(s.dir, '你', '当天工作', at(18, 12))
  expect(fs.statSync(file).nlink).toBe(2)
  if (use === '面板') expect(relay.daily.profile('甲', at(18)).日报[0]?.标题).toBe('已交付的日报')
  if (use === '开场') expect(relay.daily.opening(s.dir)).toContain('已交付的日报')
  if (use === '直接读全文') expect(relay.daily.read('甲', '2026-12-17')).toContain('已交付的日报')
  await s.tick(19)
  expect(s.draft).toHaveBeenCalledTimes(1)
  expect(s.draft.mock.calls[0]![0]).toContain('已交付的日报')
  expect(fs.readFileSync(file, 'utf8')).toBe('# 2026-12-17　已交付的日报\n')
  expect(fs.statSync(file).nlink).toBe(1)
  expect(fs.existsSync(linked) || fs.existsSync(partial)).toBe(false)
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
  expect(fs.readFileSync(other, 'utf8')).toBe('保留')
  expect(relay.daily.profile('甲', at(19)).总数).toBe(2)
})

it('日-02 仅有孤立临时文件时也清理，其他硬链接仍拒绝读', () => {
  const s = setup()
  s.toggle()
  fs.mkdirSync(s.folder)
  const temp = path.join(s.folder, '.' + randomUUID() + '.tmp')
  fs.writeFileSync(temp, '未发布')
  expect(relay.daily.profile('甲', at(18)).总数).toBe(0)
  expect.soft(fs.existsSync(temp)).toBe(false)
  fs.linkSync(s.page, path.join(s.folder, '2026-12-17.md'))
  expect(relay.daily.profile('甲', at(18)).读失败).toBe(true)
  expect(() => relay.daily.read('甲', '2026-12-17')).toThrow()
  expect(fs.statSync(s.page).nlink).toBe(2)
})
