import { redact } from '../conversation/redact'

/** 模型、思考等级的名字：不带空白和控制字符、不以 - 开头；像钥匙的整稿退回，不把原值写进台账和退回话。 */
export function pickName(x: unknown, name: '模型' | '思考'): string {
  if (typeof x !== 'string' || !x || x.length > 200 || /[\s\p{Cc}]/u.test(x) || x.startsWith('-')) {
    throw new Error(`${name}须为那家大脑可选模型表里的 id 原样（不带空格）`)
  }
  if (redact(x) !== x) throw new Error(`${name}一栏像是钥匙或密码，没收`)
  return x
}
