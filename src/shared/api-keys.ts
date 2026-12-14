export interface KeyRow {
  name: string
  variable: string
  tail: string
  by?: string
  time: number
  unreadable?: boolean
  missing?: boolean
  pending?: boolean
}
export interface KeyRequest {
  id: string
  name: string
  variable: string
  previous?: string
  expected?: number
}
export type KeyAction =
  | { action: 'list' }
  | { action: 'save'; variable: string; name: string; secret: string; expected?: number }
  | { action: 'delete'; variable: string; expected: number }
  | { action: 'retry'; variable: string }

export const keyTail = (tail: string) => tail ? '•••• ' + tail : '••••'
