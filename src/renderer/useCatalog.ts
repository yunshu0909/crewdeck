import { useEffect, useState } from 'react'
import type { Catalog } from '../shared/skills'

/** 每次打开或回到窗口都重查，等待时保留上一份清单。 */
export function useCatalog() {
  const [catalog, setCatalog] = useState<Catalog>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let seq = 0
    const load = () => {
      const current = ++seq
      window.crewdeck.skills().then(result => {
        if (seq !== current) return
        setCatalog(result)
        setFailed(false)
      }, () => {
        if (seq === current) setFailed(true)
      })
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      seq++
      window.removeEventListener('focus', load)
    }
  }, [])
  return { catalog, failed }
}
