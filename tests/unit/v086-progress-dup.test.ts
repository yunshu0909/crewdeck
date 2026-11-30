import { describe, expect, it } from 'vitest'
import { withoutProgressLines } from '../../src/shared/outcome'

// 0.8.7 第 5 件（#3）：窗口显示时去掉员工话里行首的「进度：」行。

describe('去掉话里的进度行（#3）', () => {
  it('全角、半角冒号的行首都删；首尾空行去掉，中间空行和别的字原样', () => {
    expect(withoutProgressLines('做完了。\n进度：读了首页的代码')).toBe('做完了。')
    expect(withoutProgressLines(' 进度:记下了偏好\n\n第二段\n\n进度：再看一眼\n')).toBe('第二段')
  })

  it('句子中间提到「进度：」不算标签，不动', () => {
    expect(withoutProgressLines('我把进度：记在了工作记录里')).toBe('我把进度：记在了工作记录里')
    expect(withoutProgressLines('做完了。说到进度：它只说了一半')).toBe('做完了。说到进度：它只说了一半')
  })

  it('只有进度行就删空；代码块里行首的进度行也按标签处理（和 relay 认法一致）', () => {
    expect(withoutProgressLines('进度：记下了偏好')).toBe('')
    expect(withoutProgressLines('进度：一\n\n进度：二\n')).toBe('')
    expect(withoutProgressLines('看这段：\n```\n进度：示例\n```\n完')).toBe('看这段：\n```\n```\n完')
  })

  it('只有「进度：」标题、后面跟列表：标题照留，不把列表拆散；半截话整段照留', () => {
    expect(withoutProgressLines('进度：\n- 已做完检查\n- 等待确认')).toBe('进度：\n- 已做完检查\n- 等待确认')
    expect(withoutProgressLines('先看完了。\n进度：读了首页的代码（没说完）')).toBe('先看完了。\n进度：读了首页的代码（没说完）')
  })

  it('流式时只删灰色那行已经显示出来的同一句，别的进度句先留着', () => {
    expect(withoutProgressLines('进度：甲\n进度：乙', '甲')).toBe('进度：乙')
    expect(withoutProgressLines('进度：甲\n正文\n进度：乙', '乙')).toBe('进度：甲\n正文')
    expect(withoutProgressLines('进度：甲', '乙')).toBe('进度：甲')
    expect(withoutProgressLines('进度：甲\n正文', null)).toBe('进度：甲\n正文')
  })

  it('「记住：」不归这个函数管，照留', () => {
    expect(withoutProgressLines('记住：老板喜欢短句\n进度：记下了')).toBe('记住：老板喜欢短句')
  })
})