// 模型被大脑自己的安全检查换掉时，对话里那行小字怎么写；写的和认的放在一起。

/** 「claude-opus-5-5」→「Opus 5.5」、「claude-opus-5」→「Opus 5」；认不出的给 undefined。 */
export function claudeName(full: string): string | undefined {
  const parts = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(full)
  return parts ? `${parts[1]![0]!.toUpperCase()}${parts[1]!.slice(1)} ${parts[2]}${parts[3] ? `.${parts[3]}` : ''}` : undefined
}

export const swapMark = (from: string, to: string) =>
  `${claudeName(from) ?? from} 被安全检查拦下，从这里起换成 ${claudeName(to) ?? to} 回答`

export const isSwapMark = (text: unknown): boolean => typeof text === 'string' && /^.+ 被安全检查拦下，从这里起换成 .+ 回答$/.test(text)
