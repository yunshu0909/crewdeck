import { useEffect, useRef, useState } from 'react'
import type { BrainId, SwitchOptions } from '../../shared/types'
import { candidate, fit, own, reconcile, type Draft } from './brainChoice'

export const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** 预览只用于展示，最后一次核实成功之前不能提交。 */
export function useBrainDraft(employee: string, open: boolean) {
  const [draft, setDraft] = useState<Draft>()
  const cache = useRef(new Map<BrainId, SwitchOptions>())
  const request = useRef(0)

  useEffect(() => {
    if (!open) setDraft(undefined)
    return () => { request.current++ }
  }, [open])

  function load(to?: BrainId, keep?: Draft) {
    const seq = ++request.current
    if (!to) return setDraft(undefined)
    const cached = cache.current.get(to)
    const initial = keep ?? (cached && reconcile(to, cached)) ?? { to, models: [], setting: {}, model: '', effort: '' }
    setDraft({ ...initial, checking: true, retrySwitch: false, error: undefined, guidance: false })
    if (!keep) {
      void window.crewdeck.switchPreview(employee, to).then(options => {
        if (request.current !== seq) return
        const preview = cached ? { ...cached, setting: options.setting } : options
        setDraft(old => old?.edited ? old : { ...reconcile(to, preview), checking: true })
      }, () => undefined)
    }
    void window.crewdeck.switchOptions(employee, to, keep?.model).then(options => {
      if (request.current !== seq) return
      request.current++ // 迟到的预览也不能盖掉完整目录
      if (!options.models.length) {
        setDraft(old => old && { ...old, checking: false, error: '没读到可选模型，请重试。' })
        return
      }
      cache.current.set(to, options)
      setDraft(old => reconcile(to, options, old?.edited ? old : undefined))
    }, error => {
      if (request.current !== seq) return
      request.current++
      setDraft(old => old && { ...old, checking: false, error: errText(error) })
    })
  }

  function changeModel(d: Draft, model: string) {
    const next = { ...d, edited: true, model, retrySwitch: false }
    const m = candidate(next)
    const fitted = fit(m, d.effort, d.versions)
    const updated = { ...next, effort: model === own && !m ? '' : fitted.effort, note: fitted.note }
    if (d.to === 'dsh' && m && !m.档位 && m.确认 !== true && !d.error) load(d.to, updated)
    else setDraft(updated)
  }
  return { draft, setDraft, load, changeModel }
}
