import type { QueuedMessage } from '../../shared/types'

/** 输入框上面还没发出去的话：能发的给「发出去」，都能撤回。 */
export function SendQueueList({ items, canSend, onAct }: { items: QueuedMessage[]; canSend: boolean; onAct: (id: string, action: 'send' | 'withdraw') => void }) {
  return (
    <ul className="send-queue" aria-label="待发消息">
      {items.map((item) => (
        <li key={item.id}>
          <div className="queued-content">
            <b>{item.状态}</b>
            <span title={item.文字}>{item.文字}</span>
            {!!item.附件.length && <small>{item.附件.join('、')}</small>}
            {item.原因 && <small>{item.原因}</small>}
          </div>
          {item.可发 && <button type="button" className="textbtn" disabled={!canSend} onClick={() => onAct(item.id, 'send')}>发出去</button>}
          <button type="button" className="textbtn" onClick={() => onAct(item.id, 'withdraw')}>撤回</button>
        </li>
      ))}
    </ul>
  )
}
