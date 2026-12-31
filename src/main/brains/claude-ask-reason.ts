// 权限全开时，Claude Code 自己的安全检查仍会停下来问。把它随请求带来的理由（英文原文）翻成卡上一句话。
// 只解释，不判断该不该放行。认不出的整句照抄、一个字不动：截短、压空格都会让后面的打码认不全。
// 原文核对自 Claude Code 2.1.354。

const FOUND = /^Dangerous (?:rm|rmdir) operation\b/
const UNSURE = /can.t be sure it read this command|could not be (?:fully )?checked for dangerous|could not check (?:the script|it) for dangerous removals/i

export function askReason(raw: unknown): { 问你的原因?: string } {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  if (FOUND.test(raw)) return { 问你的原因: '这条命令里有删除动作，Claude 怕删错地方，所以停下来问你' }
  if (UNSURE.test(raw)) return { 问你的原因: 'Claude 没能看懂整条命令，排除不了误删文件，所以停下来问你' }
  return { 问你的原因: `Claude 的检查要你点头，原话：${raw}` }
}
