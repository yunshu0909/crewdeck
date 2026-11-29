import type { CrewdeckApi } from '../shared/types'

declare global {
  interface Window {
    crewdeck: CrewdeckApi
  }
}
