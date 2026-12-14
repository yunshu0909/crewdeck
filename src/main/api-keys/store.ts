import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { KeyRow } from '../../shared/api-keys'
import { maskKeys, protect } from './mask'

export interface Vault {
  /** 只有确定条目不存在才返回 undefined。拒绝访问和其他故障必须抛错。 */
  read(variable: string): Promise<string | undefined>
  write(variable: string, secret: string, replace: boolean): Promise<void | 'missing' | 'duplicate'>
  remove(variable: string): Promise<void | 'missing'>
}

// 不能改变程序查找、加载器、命令行登录、模型、代理和 Crewdeck 自身的运行方式。
const reserved = /^(?:_|PATH|HOME|USER|LOGNAME|SHELL|PWD|OLDPWD|SHLVL|TMP|TEMP|TMPDIR|LANG|LANGUAGE|TERM|TZ|IFS|ENV|BASH_ENV|CDPATH|ZDOTDIR|DISPLAY|EDITOR|VISUAL|PAGER|SSH_AUTH_SOCK|SHELLOPTS|PS[0-9]|FPATH|RUBYOPT|RUBYLIB|ELECTRON_RUN_AS_NODE|HTTP_USER_AGENT|MAX_THINKING_TOKENS|DISABLE_TELEMETRY|(?:HTTP|HTTPS|ALL|NO|FTP)_PROXY|GEMINI_API_KEY|GOOGLE_API_KEY|AWS_BEARER_TOKEN_BEDROCK|__PROTO__|CONSTRUCTOR|PROTOTYPE)$/i
const prefix = /^(?:LC_|XDG_|DYLD_|LD_|NODE_|NPM_|PYTHON|PERL|GIT_|ELECTRON_|CREWDECK_|SHIPWRIGHT_|CODEX_|CLAUDE|ANTHROPIC_|OPENAI_|AZURE_OPENAI_|DSH_|DEEPSEEK_|AGY_|GOOGLE_(?:GEMINI_|GENAI_|APPLICATION_CREDENTIALS|CLOUD_))/i

export function validateKey(name: string, variable: string) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\p{Cc}]/u.test(name)) throw new Error('请填密钥名称')
  if (typeof variable !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(variable))
    throw new Error('变量名用字母、数字和下划线，开头不能是数字')
  if (reserved.test(variable) || prefix.test(variable)) throw new Error('系统或大脑在用这个变量名，请换一个')
}

type Save = { variable: string; name: string; secret: string; by?: string; expected?: number }
const tailOf = (s: string) => [...s].length <= 4 ? '' : [...s].slice(-4).join('')

export class ApiKeys {
  private file: string
  private rows: KeyRow[] = []
  private values = new Map<string, string>()
  private missing = new Set<string>()
  private broken?: string
  private writing = false
  revision = 0
  private versions = new Map<string, number>()

  constructor(state: string, private vault: Vault) {
    this.file = path.join(state, 'API密钥.json')
  }

  async load() {
    try {
      if (!fs.lstatSync(this.file, { throwIfNoEntry: false })) return
      if (!fs.lstatSync(this.file).isFile()) throw new Error()
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!Array.isArray(data)) throw new Error()
      const seen = new Set<string>()
      this.rows = data.map(({ name, variable, time, tail, by }) => {
        validateKey(name, variable)
        if (seen.has(variable) || !Number.isSafeInteger(time) || typeof tail !== 'string' ||
            ![0, 4].includes([...tail].length) || (by !== undefined && typeof by !== 'string')) throw new Error()
        seen.add(variable)
        return { name, variable, time, tail, by }
      })
    } catch {
      this.broken = '密钥清单读不出，没动原文件'
      return
    }
    for (const row of this.rows) await this.read(row)
  }

  private async read(row: KeyRow) {
    this.missing.delete(row.variable)
    let value
    try {
      value = await this.vault.read(row.variable)
    } catch {
      return // 拒绝授权或暂时不可用，保留原登记，只允许重试。
    }
    if (value === undefined) this.missing.add(row.variable)
    if (value && !value.includes('\0')) {
      protect(value)
      this.values.set(row.variable, value)
      row.tail = tailOf(value)
    }
  }

  get busy() {
    return this.writing
  }

  private check() {
    if (this.broken) throw new Error(this.broken)
  }

  list(pending?: (revision: number) => boolean): KeyRow[] {
    this.check()
    return this.rows.map(row => ({
      ...row, unreadable: !this.values.has(row.variable), missing: this.missing.has(row.variable),
      pending: pending?.(this.versions.get(row.variable) ?? 0)
    }))
  }

  environment(): NodeJS.ProcessEnv {
    return Object.fromEntries(this.rows.map(row => [row.variable, this.values.get(row.variable)]))
  }

  private async change<T>(variable: string, run: (old?: KeyRow) => Promise<T>) {
    this.check()
    if (this.writing) throw new Error('正在保存，请稍后重试')
    this.writing = true
    try {
      const result = await run(this.rows.find(row => row.variable === variable))
      this.versions.set(variable, ++this.revision)
      return result
    } finally {
      this.writing = false
    }
  }

  retry(variable: string) {
    return this.change(variable, async old => {
      if (!old || this.values.has(variable)) throw new Error('清单已变，请重新查看')
      await this.read(old)
      if (!this.values.has(variable) && !this.missing.has(variable)) throw new Error('读不出，请允许 Crewdeck 访问钥匙串后重试')
    })
  }

  save({ name, variable, secret, by, expected }: Save) {
    return this.change(variable, async old => {
      validateKey(name, variable)
      if (old && expected === undefined) throw new Error('已有这个变量名，请用「换密钥」')
      if (old?.time !== expected) throw new Error('密钥已变，请重新查看')
      if (typeof secret !== 'string' || !secret.trim() || /[\r\n\0]/.test(secret) || secret.length > 8192)
        throw new Error('请粘贴一行有效的密钥')
      if (maskKeys(name) !== name || maskKeys(variable) !== variable || name.includes(secret) || variable.includes(secret))
        throw new Error('名称和变量名不能包含密钥')
      const row: KeyRow = {
        name: name.trim(), variable, tail: tailOf(secret), by: by && maskKeys(by.replaceAll(secret, '••••')),
        time: Math.max(Date.now(), (old?.time ?? 0) + 1)
      }
      await this.commit(variable, old ? this.rows.map(item => item === old ? row : item) : [...this.rows, row], secret)
      return row
    })
  }

  delete(variable: string, expected: number) {
    return this.change(variable, async old => {
      if (!old || old.time !== expected) throw new Error('密钥已变，请重新查看')
      await this.commit(variable, this.rows.filter(item => item !== old))
    })
  }

  // 先试写只有摘要的清单，再动钥匙串。最终改名失败要撤销钥匙串那一步。
  private async commit(variable: string, next: KeyRow[], secret?: string) {
    let old = this.values.get(variable)
    if (!old && !this.missing.has(variable) && this.rows.some(row => row.variable === variable)) throw new Error('请先重试读取密钥')
    const tmp = this.file + '.' + randomUUID()
    try {
      fs.writeFileSync(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      if (secret) {
        const conflict = await this.vault.write(variable, secret, !!old)
        if (conflict) {
          // 上次在两处写入之间退出，或加载后条目被移走。先记住真实旧值以便回滚。
          old = conflict === 'duplicate' ? await this.vault.read(variable) : undefined
          if (await this.vault.write(variable, secret, old !== undefined)) throw new Error()
        }
      } else if (old) {
        // 移除已失效的登记只改清单，不能删到后来补回的同名项。
        if (await this.vault.remove(variable) === 'missing') old = undefined
      }
      try {
        fs.renameSync(tmp, this.file)
      } catch {
        try {
          if (old !== undefined) {
            if (await this.vault.write(variable, old, !!secret)) throw new Error()
          } else if (secret) await this.vault.remove(variable)
        } catch {
          this.broken = '钥匙串没能恢复，请重启 Crewdeck 核对密钥清单'
        }
        throw new Error()
      }
      this.missing.delete(variable)
      this.rows = next
      if (secret) {
        protect(secret)
        this.values.set(variable, secret)
      } else this.values.delete(variable)
    } catch {
      this.check()
      throw new Error('没能更新密钥，请检查钥匙串和清单权限后重试')
    } finally {
      try { fs.rmSync(tmp, { force: true }) } catch { /* 临时文件中只有摘要 */ }
    }
  }
}
