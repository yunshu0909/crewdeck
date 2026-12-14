import type { ReactElement } from 'react'
import type { Look } from '../../shared/types'

// 头像（设计规范 4.1）：一个色块、两只眼睛，别的什么都没有。总管固定是藏青圆角方块、黄眼睛；
// 别的员工的颜色（1～7）和形状（1～4）由主进程分好。员工设置里写的头像图一律不显示。
// 形状画法照样机的 SHAPES（40 × 40 的画布，眼睛宽 4.2、高 8、全圆角）。

export type AvState = 'idle' | 'working' | 'asking' | 'error'
export type AvSize = 'sm' | 'md' | 'big' | 'huge'

/** [形状, 眼睛中心的 y]：0 是总管专用的圆角方块，1～4 是圆、竖长、横长、拱形。 */
const SHAPES: Array<[ReactElement, number]> = [
  // 四种形状调成看着一样大（#104，Carbon 的光学等重微调）：面积差从约四成压到一成以内，眼睛不变
  [<rect x="3" y="3" width="34" height="34" rx="11" />, 20.5],
  [<circle cx="20" cy="20" r="16.5" />, 20],
  [<rect x="6" y="2.5" width="28" height="35" rx="14" />, 18.5],
  [<rect x="2" y="7" width="36" height="26" rx="13" />, 20],
  [<path d="M4 33V19.5a16 16 0 0 1 32 0V33a3.5 3.5 0 0 1-3.5 3.5h-25A3.5 3.5 0 0 1 4 33z" />, 19]
]

export function Face(props: { chief?: boolean; look?: Look; state?: AvState; size?: AvSize; ghost?: boolean; title?: string }) {
  const state = props.state ?? 'idle'
  const look = props.look ?? { 色: 1, 形: 1 }
  const [shape, cy] = SHAPES[props.chief ? 0 : Math.min(Math.max(look.形, 1), 4)]!
  const tone = props.ghost ? 'ghost' : props.chief ? 'boss' : `c${Math.min(Math.max(look.色, 1), 7)}`
  return (
    <span className={`av ${props.size ?? 'md'} ${tone} ${state}`} title={props.title} aria-hidden="true">
      <svg viewBox="0 0 40 40">
        <g className="body">
          <g className="shape">{shape}</g>
          <g className="eyes">
            <rect x="13.2" y={cy - 4} width="4.2" height="8" rx="2.1" />
            <rect x="22.6" y={cy - 4} width="4.2" height="8" rx="2.1" />
          </g>
        </g>
      </svg>
    </span>
  )
}

/** 员工的头像：一律色块加两只眼睛（员工设置里写的头像图不显示）。 */
export function Avatar(props: { e: { 总管?: boolean; 外形?: Look }; state?: AvState; size?: AvSize }) {
  return (
    <Face
      {...(props.e.总管 ? { chief: true } : {})}
      {...(props.e.外形 ? { look: props.e.外形 } : {})}
      {...(props.state ? { state: props.state } : {})}
      {...(props.size ? { size: props.size } : {})}
    />
  )
}
