// 键盘分区：照样机设置窗口那 7 条（含 ⌘, 打开设置）。

const KEYS: Array<[string, string]> = [
  ['⌘1 – ⌘9', '切到第几位员工'],
  ['⌘K', '找员工'],
  ['⌘N', '跟总管说要个新员工'],
  ['⌘I', '看这位员工的资料'],
  ['⌘,', '打开设置'],
  ['⌘.', '让它停下'],
  ['回车 / ⇧回车', '发送 / 换行']
]

export function KeysTab() {
  return (
    <>
      <div className="sw-head">
        <h2>键盘</h2>
      </div>
      <div className="sw-plain">
        <div className="box">
          {KEYS.map(([k, t]) => (
            <div className="line" key={k}>
              <span className="grow">{t}</span>
              <span className="kbd">{k}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
