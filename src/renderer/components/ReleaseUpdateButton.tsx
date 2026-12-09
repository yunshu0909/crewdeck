import { useEffect, useState } from 'react'

const api = window.crewdeck

export function ReleaseUpdateButton() {
  const [version, setVersion] = useState<string>()
  useEffect(() => {
    void api.latestRelease().then(setVersion, () => undefined)
  }, [])
  if (!version) return null

  return (
    <button type="button" className="textbtn release-update" onClick={() => void api.openLatestRelease().catch(() => undefined)}>
      有新版 {version}
    </button>
  )
}
