// 真机抽测的判定：要答案本身对，不靠关键词。
// 「进度：」「记住：」开头的行是给壳记工作记录、记忆用的，不算回答。
// 代码块里面的行不动（里面多一行就该判错）。
const answerOnly = (a) => {
  let inFence = false
  return String(a)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => {
      if (/^\s*```/.test(l)) inFence = !inFence
      return inFence || /^\s*```/.test(l) || !/^\s*(进度|记住)[:：]/.test(l)
    })
    .join('\n')
}

// 去掉空白、标点、Markdown 记号和「暗号一是」这类开头后，要和答案一字不差。
export function exactAnswer(answer, want, prefixes = []) {
  let core = answerOnly(answer).replace(/[\s`*_~#>。，、．.,!！?？:：;；「」『』“”"'（）()【】\[\]-]/g, '')
  for (const p of prefixes) core = core.replace(new RegExp(`^${p}(是|为)?`), '')
  return core === want
}

// 命令要一字不差：只去掉整段外面成对的代码标记（```sh … ``` 或 `…`），命令本身的字一个不动。
export function exactCommand(answer, cmd) {
  // 代码块外面的「进度：」「记住：」行先去掉；代码块里面的字一个不动（里面多一行就不算）
  let s = answerOnly(answer).trim()
  const fence = s.match(/^```[\w-]*\n([\s\S]*?)\n```$/)
  if (fence) s = fence[1]
  else if (/^`[^`\n]+`$/.test(s)) s = s.slice(1, -1)
  return s === cmd
}

// 这一轮它说的所有话（可能分好几段）：最后一段是答案，前面几段只能是「我去翻一下」这类过程话；
// 前面说了「没找到、只能猜、不是、例子」的，不算答上。答案部分用 check 判（exactAnswer / exactCommand）。
// 前面几段也不能提到问的那样东西（比如「暗号」「命令」）：先答一个别的、再答对的，不算。
const DOUBT = /猜|没找到|找不到|不是|并非|例子|示例|无法|不确定|不记得|不清楚|不知道|可能/
export function judgeTurn(bubbles, check, mention = []) {
  const parts = bubbles.map((b) => answerOnly(b).trim()).filter(Boolean)
  if (!parts.length) return false
  if (parts.slice(0, -1).some((p) => DOUBT.test(p) || mention.some((m) => p.includes(m)))) return false
  return check(parts.at(-1))
}

// 这一轮它说的所有话合成一段（留档、看用）。
export function wholeTurn(bubbles) {
  return bubbles.map((b) => String(b).trim()).filter(Boolean).join('\n')
}
