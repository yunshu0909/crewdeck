// 地址和其它条目的标题不参与本件的判断。
const link = /\[([^\]\n]*)\]\((?:<((?:file:\/\/|\/)[^>\n]+)>|((?:file:\/\/|\/)(?:[^()\n]|\([^()\n]*\))+))\)/g
const withdrawn = /撤回|作废|取消交付/
const unfinished = /还差|尚缺|未(?:能|曾)?(?:完成|交付|改好|生成)|没(?:有)?(?:完成|交付|做好)|尚未|并非交付|不(?:是|作|算)交付|(?:还|正|仍)在(?:修改|整理|制作|编写|准备)/
const later = /预计|计划|准备|打算|即将|将于|稍后|之后|回头|明[早天晚日]|后天|下(?:周|月|星期|次|个版本)|将来|未来|届时|才能/
// 辅助材料由链接附近的用途说明确定。“日志分析报告”“排查记录汇总”可以是成品。
const logMaterial = /(?:日志|排查记录)(?:见|如下|在)?[：:\s]*$/
const supporting = /(?:修改依据|原始意见|原因分析|参照的?(?:意见|样本)?|作为依据)(?:见|如下|在)?[：:\s]*$/
const reference = /参考|引用|示例|样例|旧[版稿件]|原[稿件文]|初稿|原始资料|交付计划|临时|草稿|仅供|对照用|[供作]对照|作为依据/
const past = /上次|上周|上月|上个版本|昨[天日]|前天|最初|之前|以前|先前|原来/
const offer = /交给你|交付|已完成|已生成|已做好|改好了|验收页|下载|成品|报告在|成果|请查收/
const actionLabel = /^(?:打开|查看|下载|预览).*(?:报告|调研|图稿|图片|架构图|对比图|演示|方案|成品|成果|验收页|清单|表格|文档)/

type Role = 'finished' | 'delivery' | 'reference' | 'incomplete' | 'neutral'
interface Candidate {
  uri: string
  role: Role
}

// 只看欠项之后有没有实际完成或正在交付的动作。标题“交付物”本身不足以解除未完成状态。
// 以“已…好/完/成”表示产出结果，另认无需结果补语的文件动作。单有“已读、已收到”不算产出。
const produced = /已(?:经)?(?:[\p{Script=Han}]{1,18}(?:好|完|而成)|(?:重新|成功|全部|正式)*(?:导出|生成|打包|整理|制作|汇总|起草|编制|撰写|绘制|编写|发出|提交|上传))/u
const completed = /(?:已(?:经)?|现在|本次|这次|今天|本轮|这轮|现)(?:全部|都|均|正式|重新|终于)*(?:完成|交付|交给|补|修|更|改|解决|做完|做好|处理|搞定|写|画)|(?:完成|完|好|交付|补齐|补上|解决)了/
function pending(words: string): boolean {
  if (withdrawn.test(words)) return true
  const open = unfinished.exec(words)
  if (open) {
    const rest = words.slice(open.index + open[0].length)
    return !(completed.test(rest) || produced.test(rest)) || unfinished.test(rest) || later.test(rest)
  }
  const action = words.search(/交付|交给|完成|提供|发给|提交/)
  if (action < 0) return false
  const before = words.slice(0, action).replace(/(?:按|依照|按照|根据)原?计划/g, '')
  return later.test(before) && !/已(?:经)?$/.test(before)
}

// 前置说明决定后面链接的用途。“按昨天反馈修好了”说的是本轮改动，
// “昨天的反馈”说的是旧附件。单有修改依据不足以证明本轮已经交付。
function purpose(text: string, explicit = false): Role {
  const words = text.replace(/临时文件(?:已|已经)?(?:删(?:除)?|清理|移除)/g, '')
  if (pending(words)) return 'incomplete'
  if (reference.test(words) || supporting.test(words)) return 'reference'
  const output = produced.test(words)
  const offered = /交付物|交给你|请查收|成果|成品/.test(words)
  if (logMaterial.test(words) && !explicit && !output && !offered) return 'reference'
  // 已完成的回复可直接交件。紧随其后的辅助说明仍能单独指定下一件的用途。
  if ((completed.test(words) || output) && (!past.test(words) || unfinished.test(words) || /补上|补齐|补好了/.test(words))) {
    return output || offered ? 'delivery' : 'finished'
  }
  if (past.test(words)) {
    const after = words.split(past).at(-1)!
    const revision = /(?:修改|改|调整|更新|修订|修正|修复|修|处理|重写|重做|优化|返工)(了|好|完|到位|如下|[：:]|$)/.exec(after)
    const basis = /根据|按|照着|依照|结合|针对/.test(words)
    if (!revision || (!basis && !/都|已经|已修/.test(after))) return 'reference'
    return /了|好|完|到位/.test(revision[1]!) ? 'delivery' : 'neutral'
  }
  return offer.test(words) ? 'delivery' : 'neutral'
}

const subject = /^(?:第[一二三四五六七八九十\d]+份(?:[和与及、]第[一二三四五六七八九十\d]+份)*|这(?:一)?(?:份|个|条|是)|此份|该(?:份|文件|版本)|前者|后者|[前后]一份|(?:以上|上述|上面|这些|全部|所有)(?:[一二两三四五六七八九十\d]+份)?|更正)/
function targets(files: Candidate[], words: string) {
  if (/^(?:以上|上述|上面|这些|全部|所有|均已|都已)/.test(words)) return files
  if (/^(?:前一份|前者)/.test(words)) return files.slice(0, 1)
  const indices = [...words.matchAll(/第(\d+|[一二三四五六七八九十])份/g)]
  if (!indices.length) return files.slice(-1)
  const numbers = indices.map(m => Number(m[1]) || '〇一二三四五六七八九十'.indexOf(m[1]!))
  return files.filter((_, i) => numbers.includes(i + 1))
}

// 只让文件自身的用途或状态回指。诸如“里面的示例也更新了”描述的是内容，
// “配套插图还未完成”另有主语，都不应撤销前一份交付。
function qualify(files: Candidate[], part: string): boolean {
  const words = part.replace(/^[\s（(*_]+|[\s）)*_]+$/g, '')
  if (!files.length || !words) return false
  const named = subject.test(words)
  const predicate = words.replace(subject, '').replace(/^(?:文件|材料|报告|版本|附件)/, '')
  // 指认旧件时，时间词必须限定文件本身；“之前那份的更新版”指向的是新稿。
  const noun = predicate.replace(/^(?:是|为|属于|还是|仍是|只是)/, '')
  const older = noun.search(past) === 0
  const fileKind = older ? noun.replace(past, '') : noun
  const current = /更新|改进|修订|修正|改写|重新|补充|缺失|缺的|补的|新版|改的/.test(fileKind)
  const oldFile = older && !current && (named || noun !== predicate)
  const asReference = /(?:仅|只|供|用作|作为|用于).{0,5}(?:参考|对照|引用|示例|样例)/.test(noun)
  const bareLabel = /^(?:参考|对照|示例|样例|草稿|原稿|旧版|引用|临时|原件|旧稿|初稿)(?:用|资料|文件)?$/.test(fileKind)
  const auxiliary = logMaterial.test(noun) || supporting.test(noun)
  const status = /^(?:已|被|暂|还|暂时|已经|均|都|尚|未|没|不|并非|作废|撤回|取消交付)/.test(predicate)
  const planned = later.test(predicate) && /交付$/.test(predicate)
  let role: Role
  if ((named || status || planned) && pending(words)) role = 'incomplete'
  else if (bareLabel || oldFile || asReference || auxiliary) role = 'reference'
  else if (/^(?:已完成|已交付|请查收|交给你)$/.test(words)) role = 'delivery'
  else return false
  for (const target of targets(files, words)) {
    if (target.role === 'neutral' || role !== 'delivery') target.role = role
  }
  return true
}

function evaluateLine(line: string, parent: Role) {
  const matches = [...line.matchAll(link)]
  const candidates: Candidate[] = []
  let active = parent
  let index = 0
  for (const clause of line.replace(link, '\u0000').split(/[，,。；;]/)) {
    const parts = clause.split('\u0000')
    if (parts.length === 1 && qualify(candidates, clause)) continue
    for (let i = 0; i < parts.length; i++) {
      let text = parts[i]!
      if (i > 0) {
        // 两个链接中间的紧邻括注归前一件，余下的文字只解释后一件。
        if (i === parts.length - 1) {
          qualify(candidates, text)
          break
        }
        const note = /^\s*[（(][^）)]*[）)]/.exec(text)
        if (note) {
          qualify(candidates, note[0])
          text = text.slice(note[0].length)
        }
      }
      const before = purpose(text)
      if (active === 'incomplete' && (completed.test(text) || produced.test(text)) && before !== 'incomplete') active = 'neutral'
      if (before !== 'neutral' && (active !== 'incomplete' || candidates.length)) active = before
      if (parts.length === 1) break
      const match = matches[index++]!
      const label = match[1]!.trim()
      const use = purpose(label, active === 'delivery')
      let role = active
      if (use === 'reference' || use === 'incomplete') role = use
      if (role === 'neutral' && actionLabel.test(label)) role = 'delivery'
      candidates.push({ uri: (match[2] ?? match[3])!, role })
    }
  }
  return { scope: active, candidates }
}

/** 仅正式回复调用。列表继承上级用途，同级文件独立判断，代码和引用不参与。 */
export function deliveredLinks(text: string, safe: (line: string) => boolean): string[] {
  const scopes: Array<{ depth: number; role: Role }> = []
  const files: Candidate[] = []
  let fenced = false
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    if (/^\s*(?:```|~~~)/.test(raw)) {
      fenced = !fenced
      scopes.length = 0
      continue
    }
    const line = raw.replace(/`[^`]*`/g, '')
    if (fenced || /^\s*(?:>|进度[：:])/.test(line) || !safe(line)) {
      scopes.length = 0
      continue
    }
    const item = /^(\s*)(?:[-*+]\s+|\d+[.)、]\s*)/.exec(line)
    const depth = item ? item[1]!.length : line.replace(link, '').replace(/[*_·\s]/g, '') ? -1 : 0
    while (scopes.length && scopes.at(-1)!.depth >= depth) scopes.pop()
    const { scope, candidates } = evaluateLine(line, scopes.at(-1)?.role ?? 'neutral')
    if (!candidates.length || /[：:]\s*$/.test(line)) {
      scopes.push({ depth, role: scope })
      if (subject.test(line.trim())) {
        qualify(files, line.trim().replace(/[。！]$/, ''))
      }
    }
    files.push(...candidates)
  }
  return files.filter(f => f.role === 'delivery' || f.role === 'finished').map(f => f.uri)
}
