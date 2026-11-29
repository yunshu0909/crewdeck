import crypto from 'node:crypto'
import type { AskDetail } from '../brains/types'

// 确认中转：每张卡一个随机编号，绑定员工、会话、这一轮、大脑那边的请求号。
// 只能答一次；作废了就答不了。壳从不自己答。

export interface Card {
  卡: string
  员工: string
  会话: string
  轮?: string
  大脑请求: string
  ask: AskDetail
  状态: '等你' | '已答' | '作废'
}

export class Broker {
  private cards = new Map<string, Card>()

  open(c: Omit<Card, '卡' | '状态'>): Card {
    const card: Card = { ...c, 卡: crypto.randomUUID(), 状态: '等你' }
    this.cards.set(card.卡, card)
    return card
  }

  /** 看一眼还在等你的卡（不取走）。 */
  peek(卡: string, 员工: string): Card {
    const c = this.cards.get(卡)
    if (!c || c.员工 !== 员工 || c.状态 !== '等你') throw new Error(c?.状态 === '已答' ? '这张卡已经答过了' : '这张卡已经作废了')
    return c
  }

  /** 你点了卡：核对后取走（之后再点就不算）。 */
  take(卡: string, 员工: string): Card {
    const c = this.cards.get(卡)
    if (!c || c.员工 !== 员工) throw new Error('这张卡已经作废了')
    if (c.状态 === '已答') throw new Error('这张卡已经答过了')
    if (c.状态 === '作废') throw new Error('这张卡已经作废了')
    c.状态 = '已答'
    return c
  }

  expire(match: (c: Card) => boolean): Card[] {
    const out: Card[] = []
    for (const c of this.cards.values()) {
      if (c.状态 === '等你' && match(c)) {
        c.状态 = '作废'
        out.push(c)
      }
    }
    return out
  }

  pending(员工?: string): Card[] {
    return [...this.cards.values()].filter((c) => c.状态 === '等你' && (!员工 || c.员工 === 员工))
  }
}
