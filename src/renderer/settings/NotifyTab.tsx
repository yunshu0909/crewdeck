import { useEffect, useRef, useState } from 'react'
import type { NotifySettings } from '../../shared/types'

// 通知分区：四个开关照旧读写 api.settings()/api.setSettings()；连点以最后一下为准。

const api = window.crewdeck
const DEFAULTS: NotifySettings = { 问了你: true, 做完了: true, 出错: true, 程序坞: true }
const ITEMS: Array<[keyof NotifySettings, string]> = [
  ['问了你', '员工问了你'],
  ['做完了', '员工做完了'],
  ['出错', '员工出错停住了'],
  ['程序坞', '程序坞图标上显示没看的数']
]

export function NotifyTab() {
  const [value, setValue] = useState<NotifySettings>()
  const [err, setErr] = useState<string>()
  const want = useRef<NotifySettings | undefined>(undefined)

  useEffect(() => {
    void api.settings().then(setValue, () => setValue(DEFAULTS))
  }, [])

  const change = async (k: keyof NotifySettings) => {
    if (!value) return
    const next = { ...value, [k]: !value[k] }
    want.current = next
    setValue(next)
    setErr(undefined)
    try {
      await api.setSettings(next)
    } catch (e) {
      // 没存下：之后你没再点，才照实显示存着的那份
      const saved = await api.settings().catch(() => next)
      if (want.current === next) setValue(saved)
      setErr(String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  return (
    <>
      <div className="sw-head">
        <h2>通知</h2>
      </div>
      <div className="sw-plain">
        <div>
          <h4>什么时候叫你</h4>
          <div className="box">
            {ITEMS.map(([k, t]) => (
              <div className="line" key={k}>
                <span className="grow">{t}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={!!value?.[k]}
                  aria-label={t}
                  className={`sw${value?.[k] ? ' on' : ''}`}
                  disabled={!value}
                  onClick={() => void change(k)}
                />
              </div>
            ))}
          </div>
        </div>
        {err && <div className="bad-text">{err}</div>}
      </div>
    </>
  )
}
