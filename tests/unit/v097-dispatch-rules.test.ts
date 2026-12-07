import { describe, expect, it } from 'vitest'
import { buildInstructions } from '../../src/main/brains/instructions'
import { dispatchInstructions } from '../../src/main/tasks/instructions'

// 0.9.7：派活规范改成「员工自己定什么时候派，Crewdeck 只定护栏」（#45）
// 巡检 B1：帮手问绕过护栏/花钱/往外发，不能替老板答；B2：汇报先说结论；A2：补话要等这一轮结束

describe('派活说明：员工自己定何时派，Crewdeck 只定护栏', () => {
  const text = dispatchInstructions('/tmp/员工', 'claude')

  it('不再替员工决定什么时候派，改由它照自己的说明判断', () => {
    expect(text).not.toContain('一两分钟')
    expect(text).not.toContain('要改东西、或要干一两分钟以上的活')
    expect(text).toContain('自己做还是派出去，由你自己判断')
    expect(text).toContain('你的「我是谁」或「方法」里写了的，照那里的来')
    expect(text).toContain('改东西的先复述、等老板说「对」')
  })

  it('同一目录一次一件照留；同项目并行每件自己的文件夹，避开帮手目录并成一句', () => {
    expect(text).toContain('同一目录或上下级目录里会改的活一次做一件')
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

  it('告诉员工帮手可能再开子代理，这些也花额度', () => {
    expect(text).toContain('自己再开子代理')
    expect(text).toContain('这些也花额度')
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
    const plain = buildInstructions({
      名字: '甲员工',
      头衔: '',
      我是谁: '我是甲员工。',
      文件夹: '/tmp/员工/甲',
      工作目录: '/tmp/项目',
      方法: [],
      记忆: []
    })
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