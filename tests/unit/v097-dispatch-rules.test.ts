import { describe, expect, it } from 'vitest'
import { buildInstructions } from '../../src/main/brains/instructions'
import { parseRoster } from '../../src/main/helpers/roster'
import { childInstructions, dispatchInstructions } from '../../src/main/tasks/instructions'
import { tempRoot } from './helpers'

describe('派活说明：通用规则和员工自己的分工', () => {
  const employee = {
    名字: '甲员工', 头衔: '', 我是谁: '我是甲员工。', 文件夹: tempRoot(),
    工作目录: '/临时/项目', 方法: [], 记忆: [], 大脑: 'claude' as const
  }
  const text = dispatchInstructions(employee.文件夹, employee.大脑)
  const instructions = buildInstructions({ ...employee, 派活: true })

  it('D1 没有名单也默认自己做，保留分工来源和改动确认', () => {
    expect(instructions).toContain(text)
    expect(instructions).not.toMatch(/你是监工|你手下有后台帮手|由你自己判断/)
    expect(text).toMatch(/老板只跟你说话.*每件事到哪了、结果是什么/)
    expect(text).toMatch(/默认自己做.*单轮.*聊思路定方案.*写规范.*出交互设计稿.*写首版样稿.*不派后台/)
    expect(text).toMatch(/「我是谁」.*「方法」.*帮手名单\.md.*分工.*派活规矩.*照那里的来/)
    expect(text).toContain('改东西的先复述、等老板说「对」')
  })

  it('D2 只有三类情况才派后台，派后马上能接着聊', () => {
    expect(text).toMatch(/只有.*三类情况.*才.*「派出」/)
    expect(text).toMatch(/换另一家大脑.*独立审核.*挑刺对账/)
    expect(text).toMatch(/范围已拍板且步骤长.*空出来.*聊别的事/)
    expect(text).toMatch(/互不依赖.*只读巡检.*各自独立.*代码副本.*开发/)
    expect(text).toContain('派到后台就马上空出来接着聊，老板不用说「派到后台」')
  })

  it('D3 试稿探路只看一个，并行有前提且受名单限制', () => {
    expect(text).toContain('默认一次只派 1 个')
    expect(text).toMatch(/方向未定.*试写样稿.*探路.*每次只准做 1 个给老板看/)
    expect(text).toMatch(/只有老板明说.*并行查.*横评.*或.*逐件确认.*目录完全隔离.*才.*一次派多个/)
    expect(text).toMatch(/帮手名单\.md.*件数.*禁并行.*按名单限制/)
  })

  it('D4 按是否马上需要输出区分当场跑和交给 Crewdeck 跑', () => {
    expect(text).not.toContain('分钟')
    expect(text).toMatch(/马上要看.*输出.*往下想.*回下一句话.*短查询.*小校验.*当场自己跑/)
    expect(text).toMatch(/整套测试.*打包编译.*定版测试.*大目录扫描.*不用盯.*最后成败.*对话空出来.*托盘看进度/)
    expect(text).toMatch(/别在自己对话里跑.*『跑命令』稿.*交给 Crewdeck/)
    expect(text).toContain('Crewdeck 跑完会给你发一轮结果，你接着干。命令拿不到键盘输入，要确认的先在命令里写好')
  })

  it('D5 主员工和两种方式的子活都禁用命令行自带的子代理或后台工具', () => {
    const ban = '禁止用命令行自带的子代理或后台工具'
    expect(text).toContain(ban)
    expect.soft(text).not.toContain('自己再开子代理')
    for (const mode of ['只读', '会改'] as const) {
      const child = childInstructions(employee.文件夹, '任务', mode, [])
      expect(child).toContain('别派子活')
      expect(child).toContain(ban)
    }
  })

  it('员工、分身和帮手跑命令都拆开写，删东西单独一条，不为躲确认换写法', () => {
    const own = buildInstructions(employee)
    const clone = buildInstructions({ ...employee, 分身目录: '/临时/分身' })
    for (const said of [own, clone, childInstructions(employee.文件夹, '任务', '只读', []), childInstructions(employee.文件夹, '任务', '会改', [])]) {
      expect(said).toMatch(/命令拆开写.*改内容、写脚本、跑检查各自一条/)
      expect(said).toMatch(/删东西单独一条.*完整路径/)
      expect(said).toMatch(/该问老板的照旧问.*不许换个写法躲开/)
    }
  })

  it('帮手被拒绝后：只有本来就许做、单纯写太绕的才重跑，别的交回', () => {
    for (const mode of ['只读', '会改'] as const)
      expect(childInstructions(employee.文件夹, '任务', mode, [])).toMatch(/会被直接拒绝.*交代许做.*不删东西.*拆简单再跑.*要删东西、另要授权或原因不明.*交回主员工/)
  })

  it('D6 分工和调度限制放在名单的负责栏，栏内不再分段', () => {
    const roster = instructions.split('## 帮手名单')[1]!.split('## 规矩')[0]!
    expect(roster).toMatch(/分工.*调度限制.*帮手名单\.md.*自己 · 负责什么.*帮手.*「负责什么」/)
    expect(roster).toMatch(/一次限派几个.*禁并行/)
    expect(roster).toMatch(/同一栏内用逗号或括号.*别多加.*·.*不写进普通记忆/)
    const { rows, issues } = parseRoster([
      '- Fable · claude · fable · high · 审文案（严禁并行，一次只派 1 个）',
      '- 自己 · 谈需求、出设计稿、写首版样稿（一次 1 版）'
    ].join('\n'))
    expect(issues).toEqual([])
    expect(rows.map(row => row.负责)).toEqual(['审文案（严禁并行，一次只派 1 个）', '谈需求、出设计稿、写首版样稿（一次 1 版）'])
  })

  it('同项目并行每件自己的文件夹，避开帮手目录', () => {
    expect(text).not.toContain('一次做一件')
    expect(text).not.toContain('不同目录可以同时做')
    expect(text).toContain('排没排上、开没开工以台账为准')
    expect(text).not.toContain('同一项目已有活在改时会排在后面')
    expect(text).toContain('每件给它自己的文件夹')
    expect(text).toContain('代码副本')
    expect(text).toContain('派活单写那个文件夹')
    expect(text).toContain('自己干活时别去改帮手正在改的文件夹')
    expect(text).not.toContain('工作时避开会改的帮手正在改的目录')
  })

  it('派给哪个大脑照员工自己的说明，不再按贵贱难易分', () => {
    expect(text).not.toContain('简单、量大的交给便宜的')
    expect(text).not.toContain('难的、要判断的交给强的')
    expect(text).toContain('派给谁照你自己说明里写的')
    expect(text).toContain('没写就用你自己的大脑')
    // #65：别的大脑点名了模型就能派，不再一律退回
    expect(text).toContain('写了「模型」可派')
  })

  it('帮手问绕过工具限制或护栏、花钱、往外发的，必须转给老板问清选项（普通轮也管用）', () => {
    expect(text).toMatch(/绕过[^。]*护栏/)
    expect(text).toContain('要花钱')
    expect(text).toContain('往外发')
    expect(text).toContain('不能替老板答')
    expect(text).toContain('转给老板问清选项')
    const asks = text.split('\n').find((line) => line.includes('必须转给老板问清选项'))
    expect(asks?.startsWith('- 帮手的问题能自己定就自己定')).toBe(true)
    expect(asks).not.toContain('收到【Crewdeck 内部轮】')
  })

  it('汇报先说结论和要老板做什么，没变化的不重复；不派活的员工也拿得到', () => {
    const plain = buildInstructions({ ...employee, 派活: false })
    expect(plain).toContain('## 规矩')
    expect(plain).toContain('对老板汇报先说结论和要他做什么')
    expect(plain).toContain('没变化的事不重复说')
    expect(plain).not.toContain('## 派活')
  })

  it('帮手没停下来时不能接着说（做着的、排队的都算），先记下，等能续话时再投', () => {
    expect(text).toContain('帮手没停下来（还在做或排着队）时不能「接着说」')
    expect(text).toContain('等它回到「等员工回答」「做完」「卡住」再投')
    expect(text).toContain('确认送到之前，别对老板说「已经交代了」')
  })
})