import type { ReactNode } from 'react'

const Svg = ({ size, children }: { size: number; children: ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
export const Lens = () => <Svg size={13}><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5 14 14" /></Svg>
export const Folder = () => <Svg size={15}><path d="M2.5 5.5V4a1 1 0 0 1 1-1h3L8 5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" /></Svg>
export const Tick = () => <Svg size={11}><path d="M3 8.5 6.5 12 13 4.5" /></Svg>
