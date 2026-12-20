import { DSH_DEFAULT_MODEL, DSH_OFFICIAL } from '../employees/brain-settings'

// DeepSeek Harness 的配置层：从它打出的整份配置里只读「默认模型」那一项，写 Crewdeck 自己那层覆盖配置。
// （从 dsh.ts 原样挪出，dsh.ts 是冻结行数的大文件。）

// 模型、档位的值原样交回给它：只收字母数字和 . _ -（不写死有哪些，列表全用它报的）
export const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** 它自己设置里的默认模型和思考等级（「agent-default-model」那一项）。 */
export type DshDefault = { provider: string; model: string; effort?: string }
/** 读默认的结果：读到了 / 确认没有这一项（官方兜底）/ 有这一项但读不懂或读不了（不能猜）。 */
type DshDefaultRead = { state: 'found'; value: DshDefault } | { state: 'none' } | { state: 'invalid' }

// 供应商、模型名都照它报的收；`@` 开头的模型 ID（有的供应商这样写）也要认，别把合法的第三方默认判成读不懂。
const DEFAULT_PART = /^[A-Za-z0-9@][A-Za-z0-9@._:/-]{0,127}$/

/** 从 `dsh --dump-config` 打出的整份配置里只取「默认模型」那一项（供应商、模型、思考等级）；别的一概不看、不留。 */
export function readDefaultFromDump(dump: string): DshDefaultRead {
  const lines = dump.split('\n')
  const start = lines.findIndex((l) => l.trim() === '- id: agent-default-model')
  if (start < 0) return { state: 'none' }
  const found: Record<string, string> = {}
  for (const line of lines.slice(start + 1)) {
    if (/^- /.test(line) || /^#/.test(line)) break
    const m = /^\s+(provider|model|reasoningEffort):\s*(.+?)\s*$/.exec(line)
    if (m) found[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2')
  }
  const { provider, model, reasoningEffort } = found
  // 这一项在、但供应商或模型读不懂：不能当成「没设默认」去走官方按量
  if (!provider || !model || !DEFAULT_PART.test(provider) || !DEFAULT_PART.test(model)) return { state: 'invalid' }
  return { state: 'found', value: { provider, model, ...(reasoningEffort && SAFE.test(reasoningEffort) ? { effort: reasoningEffort } : {}) } }
}

/** 只认可用的默认；没有这一项或读不懂都返回 undefined（要区分这两种情况的调用者用 readDefaultFromDump）。 */
export function defaultFromDump(dump: string): DshDefault | undefined {
  const got = readDefaultFromDump(dump)
  return got.state === 'found' ? got.value : undefined
}

/** 覆盖层：凭据文件在哪、起步模型（它自己设置里的默认；读不到用官方 flash）、权限全开。不写钥匙。 */
export function dshPatch(credentials: string, start?: DshDefault, draftOnly = false): string {
  return [
    '# Crewdeck 生成：告诉 DeepSeek Harness 它自己的凭据文件在哪（Crewdeck 不读这个文件），起步模型用它自己设置里的默认',
    '- id: credentials', '  config:',
    `    path: ${JSON.stringify(credentials)}`,
    '    watch: false',
    '- id: acp', '  config:',
    `    provider: ${JSON.stringify(start?.provider ?? DSH_OFFICIAL)}`,
    `    model: ${JSON.stringify(start?.model ?? DSH_DEFAULT_MODEL)}`,
    // 日报独立起草沿用默认权限，遇到工具请求就中止。
    ...(draftOnly ? [] : ['- id: permission', '  config:', '    defaultPreset: danger-full-access']),
    ''
  ].join('\n')
}
