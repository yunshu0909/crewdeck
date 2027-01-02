// 窗口文件用相对 tests/e2e 的完整名字（省去 .e2e.ts）。同一行为可以有多个入口。
// unit 匹配单测名，source 匹配 src/ 下的路径。新增源码未登记时，合并检查默认跑全应用。
const group = (names, unit, source) => ({ e2e: names.split(' '), unit, source })

export const groups = {
  memory: group('daily-summary long-page first-page clones skills-panel brain switch',
    /^(daily-summary|main-log|long-page|clones-relay|conversation|internal-turn|v086-instruction-update|handoff|work-continuity)/,
    /^(main\/main-log\.ts|main\/memory\/(daily(-files|-limits|-material|-rules)?|long-page|first-page|page-state|rules|store)\.ts|shared\/long-page\.ts|renderer\/(components\/(LongPage|DailySection)\.tsx|styles\/(long-page|daily)\.css))$/),
  sidebar: group('roster departments v0944-drag-order v08-look v081-avatar v086-chief-back v086-doing-line clones-ui v08-panel',
    /^(sidebar-|departments?-|repo-guards|avatar|v0944-|v08-look|v086-(chief-back|doing-line)|employees)/,
    /^(main\/(sidebar|paths|departments-ipc)\.ts|main\/employees\/department(s|-draft)\.ts|shared\/departments\.ts|renderer\/(components\/(Sidebar\.tsx|SidebarSearch\.tsx|sidebarModel\.ts|Avatar\.tsx|departments\/[^/]+\.tsx?)|styles\/departments\.css))$/),
  'profile-skills': group('profile-tabs v08-panel peer-access window v081-avatar switch clones-ui clone-close-confirm v082-routine brain-chat',
    /^(employees|skills-|isolation|dev-employee|switch|v08-panel|v082-routine|profile-context)/,
    /^(main\/(skills\/(catalog|files|plugins)|employees\/extras|profile-context)\.ts|renderer\/(components\/Profile(Tools|Context|Helpers)?\.tsx|useCatalog\.ts|settings\/SkillsTab\.tsx|styles\/(skills|profile-tabs)\.css)|shared\/skills\.ts)$/),
  employees: group('roster window peer-access v082-delete v086-chief-back v086-chief-card v0918-draft-check v0918-draft-red fixed-brief v08-cards',
    /^(roster-|employees|chief|dev-employee|fixed-brief|hire|v08-chief|v082-delete|v086-chief|v0918-draft)/,
    /^(main\/roster\/(desk|ipc|kept|post|said)\.ts|shared\/roster\.ts|renderer\/(components\/RosterCards\.tsx|styles\/roster\.css)|main\/employees\/(draft-watch|drafts|fixed-brief|format|guard|hired|look|template|work-dir)\.ts|renderer\/components\/DraftView\.tsx)$/),
  clones: group('clone-close-confirm clone-close-stuck clones-lifecycle clones-ui clones v082-delete progress-tray',
    /^(clones-|usage-clone|v082-delete)/, /^main\/clones\/store\.ts$/),
  chat: group('window brain-wait chat-autoscroll send-queue v08-cards v08-look v086-doing-line v086-progress-dup v087-clear-on-send v0911-readable brain-chat new-chat',
    /^(chat-|new-chat|conversation|send-queue|relay|choice|async-choice|v08-(cards|look)|v086-(doing|progress)|markdown)/,
    /^(main\/(conversation\/(log|new-chat|redact|target)|send-queue|relay)\.ts|renderer\/(components\/(Composer|Timeline|Cards|NewChat|SendQueueList)\.tsx|styles\/new-chat\.css)|shared\/(choice|new-chat|outcome)\.ts)$/),
  approvals: group('brain claude dsh agy switch v08-cards no-port',
    /^(broker|choice|async-choice|no-server|stop-|agy-review)/,
    /^(main\/approvals\/broker\.ts|main\/pick-choice\.ts|shared\/ask\.ts|renderer\/useAsk\.ts|renderer\/components\/AskCard\.tsx|renderer\/components\/ApprovalCard\.tsx)$/),
  files: group('open-image open-link-image overlay-close v082-attach v084-filecard viewer v0911-readable v08-cards',
    /^(open-image|viewer|markdown|v082-attach|v084-filecard)/,
    /^(main\/(attachments|open-image|viewer|brains\/attach)\.ts|renderer\/components\/(Attachments|FileCard|Markdown|Overlays)\.tsx|shared\/markdown\.ts)$/),
  progress: group('progress-tray dsh-task-progress tasks-pilot v086-progress-dup v086-doing-line stuck-cards overlay-close viewer v084-filecard',
    /^(progress-tray|tray-progress|tasks-|task-runner|v086-(doing|progress))/,
    /^(main\/tasks\/progress\.ts|renderer\/components\/ProgressTray\.tsx)$/),
  tasks: group('task-commands tasks-cleanup tasks-pilot stuck-cards dsh-task-progress progress-tray fixed-brief peer-access v0812-codex-lock',
    /^(tasks?-|no-task|post-cap|internal-turn|v0102-|v097-dispatch)/,
    /^main\/tasks\/(enabled|instructions|leaks|models|pages|protocol|silence|target)\.ts$/),
  routines: group('v082-routine v086-chief-back routine-third-party gold-watch', /^(v082-routine|watch-)/,
    /^(main\/(routines\/(parse|progress)|watch\/[^/]+)\.ts|shared\/watch\.ts|renderer\/(components\/Watch\.tsx|styles\/watch\.css))$/),
  brain: group('brain brain-wait brain-chat brain-chat-quota brain-popup brain-refresh brain-seg-grid default-deepseek drop-zcode switch model-switch-context model-version v0101-model-lists v0101-model-lists-fix v08-panel v087-claude-model-name v088-dsh-providers provider-context model-swap new-chat',
    /^(brain-settings|brain-wait|current-brain|drop-zcode|handoff|model-|switch|v0101-|continuity-|work-continuity)/,
    /^(main\/(brains\/(current|model-swap|model-versions|refresh|types|instructions|wait|pids)|employees\/brain-settings|handoff\/(build|official|prompt|route|switch)|continuity\/(delivery|prepare|project|records|sharing))\.ts|renderer\/(components\/(BrainBadge\.tsx|BrainLine\.tsx|brainChoice\.ts|useBrainDraft\.ts|brain-icons\/[^/]+\.svg)|styles\/brain-popup\.css)|shared\/model-swap\.ts)$/),
  engines: group('agy claude claude-live-settings codex-live-settings dsh dsh-live-settings dsh-task-progress brain brain-refresh switch v0812-codex-lock v0812-dsh-effort v087-claude-model-name v088-dsh-providers',
    /^(agy|claude|codex|dsh|relay|isolation|v0812-|v088-|v0938-)/,
    /^main\/brains\/(agy|claude|claude-models|codex|codex-config|dsh|dsh-config|dsh-resume|types|instructions)\.ts$/),
  access: group('brain-access provider-ui brain-refresh brain-popup v0919-keys-page-removed usage-settings',
    /^(brain-access|locate|provider-|current-brain)/,
    /^(main\/brains\/(access|locate)\.ts|renderer\/(settings\/(AccessTab\.tsx|icons\/[^/]+\.svg)|styles\/access\.css))$/),
  provider: group('provider routine-third-party provider-context provider-ui model-switch-context v088-dsh-providers brain-chat brain-access',
    /^provider-/, /^(main\/provider\/(classify|conflicts|guard|launch|presets|store|test|verify)\.ts|renderer\/settings\/ProviderTab\.tsx)$/),
  'settings-keys': group('v0919-keys-page-removed usage-settings quota-labels quota-settings provider-ui brain-access',
    /^(api-keys|provider-|conversation|isolation)/,
    /^(main\/api-keys\/(mask|request|store|vault)\.ts|renderer\/(components\/KeyCard\.tsx|settings\/ApiKeysTab\.tsx|styles\/api-keys\.css)|shared\/api-keys\.ts)$/),
  quota: group('quota-labels quota-progress quota-settings brain-chat-quota brain-chat v08-panel',
    /^(quota|chat-quota|v097-quota)/,
    /^(main\/quota\/(agy|available|children|claude|codex|dsh|index|last|store|why)\.ts|renderer\/(components\/useChatQuota\.ts|settings\/QuotaTab\.tsx)|shared\/(chatQuota|quota)\.ts)$/),
  usage: group('usage-settings usage-tail staff-page clones-lifecycle quota-labels',
    /^(usage|staff-page)/, /^(main\/usage\/(agy|claude|codex|day|dedupe|dsh|family|gc|index|ledger|merge-days|page-ipc|page-process|page-reader|processes|receipts|roster|scan-process|scan|selfcheck|staff|staff-process|types|view|zstd)\.ts|renderer\/(settings\/((UsageChart|UsageTab|EmployeeRows|StaffTab)\.tsx|usageNav\.ts)|styles\/staff\.css)|shared\/(usage|staff)\.ts)$/),
  notify: group('v08-notify v08-panel v0919-keys-page-removed',
    /^(v08-notify|system-notify|dock-badge)/,
    /^(main\/(notify\.ts|system-notify\.ts|native\/notification-permission\.mm)|renderer\/settings\/Notify(Cards|Tab)\.tsx|shared\/notify-badge\.ts)$/),
  update: group('release-update', /^(auto-update|mac-app-update|release-update)/,
    /^(main\/(mac-app-update|release-download|release-setup|release-update)\.ts|renderer\/(components\/ReleaseUpdateButton|settings\/AboutTab)\.tsx)$/),
  'whats-new': group('whats-new release-update', /^whats-new/,
    /^(main\/whats-new\.ts|shared\/whats-new\.ts|renderer\/(main\.tsx|components\/WhatsNew\.tsx|settings\/AboutTab\.tsx|styles\/whats-new\.css))$/),
  pack: group('pack', /^mac-app-update/, /^shared\/mac-signing\.json$/)
}

// 允许同批分支稍后加入的确切文件名。只有实际存在的文件才会送给 Playwright。
const incoming = new Map([
  ['sidebar-groups', 'sidebar'], ['api-keys', 'settings-keys'], ['skills-panel', 'profile-skills']
])

export function groupsForTest(file) {
  const stem = /^tests\/e2e\/(.+)\.e2e\.ts$/.exec(file)?.[1]
  return Object.keys(groups).filter(key => groups[key].e2e.includes(stem) || incoming.get(stem) === key)
}

// 完整测试里等别的窗口都跑完、再一个一个跑的：usage-tail 量主进程卡顿的毫秒数，别的窗口抢处理器会算成它卡；pack 会重建别的窗口正在读的 out/。
export const alone = ['pack', 'usage-tail']

// 用文件 + 标题前缀（编号后的空格也参与匹配）标识用例。标题改动由单测检查。
export const core = {
  window: ['E1 ', 'E2 ', 'E3 ', 'E4 ', 'E5 '],
  brain: ['V1 ', 'V3 ', 'V3b ', 'V3c ', 'M6 '],
  switch: ['W1 W2 '],
  'brain-access': ['检查接入从面板跳到指定一家'],
  'drop-zcode': ['E1 '],
  'clones-lifecycle': ['A2/A3/A5/R7/R8 '],
  'progress-tray': ['对话页输入框上方显示手上的活'],
  'v084-filecard': ['C1 '],
  viewer: ['W16 '],
  'v08-notify': ['N1 ', 'N6 '],
  'v0944-drag-order': ['V1 '],
  'v086-chief-back': ['E1 '],
  claude: ['W14 '],
  'chat-autoscroll': ['A9 '],
  'send-queue': ['强退后保留附件和话']
}

// 只识别改动块自身，不从文件里其它未改的 import、相邻 IPC 或文件名猜影响范围。
const wiring = /^src\/(main\/index\.ts|preload\/index\.ts|shared\/types\.ts|renderer\/(App\.tsx|settings\.tsx|(settings\/)?SettingsWindow\.tsx|(styles\/)?(app|settings)\.css))$/
const signals = {
  sidebar: /sidebar|reorder|employeeOrder|\.emp\b|\.side\b|侧栏/i,
  'profile-skills': /skills?|profile|useCatalog|\.whoami|技能|插件/i,
  'settings-keys': /api[-_]?keys?|answer[-_]?key|keysTab|keyCard|keyVault|密钥/i,
  access: /brain[-_]?access|brains\/access|accessTab|access\.css|inspect[-_]?brain|大脑接入/i,
  provider: /provider|\.pv-|供应商/i,
  brain: /brain(Line|Badge|Icon|Choice|Draft|Label|Pop)|brain-(?!access)|switchBrain|switch-|handoff|modelVersion|主脑|当前大脑|换大脑/i,
  engines: /brains\/(codex|claude|agy|dsh)/i,
  quota: /quota|额度/i,
  usage: /usage|用量/i,
  progress: /progress(Panel|Tray)|\bprogress\b|tray|activeTask|selectedTask|\.t(l)?-|待验收|托盘/i,
  tasks: /tasks?[-/]|taskRunner|后台活/i,
  files: /fileCard|open[-_]?(image|link)|read-text|note-opened|attachments?|viewer|markdown|pageOpened|pageVersions|webPageKey|验收页|文件卡/i,
  approvals: /approval|broker|\banswer\b(?!-key)|pick-choice|确认卡/i,
  chat: /timeline|composer|send-queue|queue-action|\.say\b|\.bubble\b|(?<![.\w-])(send|submit|retry|older)\b|输入框/i,
  clones: /clone|分身/i,
  employees: /draftView|drafts|hire|accept-guard|create-demo|restore-chief|入职/i,
  notify: /notif(y|ication)|badgeHint|通知/i,
  routines: /routine|例行任务/i,
  update: /release|aboutTab|restart-for-update|自动更新/i,
  'whats-new': /whats-?new|changelog|更新内容|更新日志|'about'|#about/i
}

// 这些分区在同一条接入/换脑链路里共用类型、页签和样式。其它跨区接线一律退回全套。
const brainWiring = new Set(['access', 'provider', 'brain', 'quota', 'engines'])
const signalGroups = text => Object.keys(signals).filter(name => signals[name].test(text))

// 只增加一个页签时，旧分区在类型联合和默认回退表达式中会被逐字带过来。
function changedWiring(lines) {
  const before = lines.filter(l => l.startsWith('-')).join('\n')
  const after = lines.filter(l => l.startsWith('+')).join('\n')
  const stableTab = tab => before.includes(tab) && after.includes(tab)
  return lines.map(l => l.slice(1).trim())
    .filter(s => s && !/^(\/\/|\/\*|\*)/.test(s))
    .map(s => {
      if (/^type Tab = /.test(s)) return s.replace(/'\w+'/g, tab => stableTab(tab) ? '' : tab)
      return s.replace(/\? '\w+' : '\w+'/g, fallback => stableTab(fallback) ? '' : fallback)
    })
    .join('\n')
}

function wiringGroups(hunks) {
  const found = new Set()
  let common
  for (const hunk of hunks) {
    const lines = hunk.split('\n')
    const header = lines[0]?.startsWith('@@') ? lines.shift().split('@@')[2] : ''
    const changed = changedWiring(lines)
    if (!changed) continue
    for (const [, file] of changed.matchAll(/(?:from|import)\s+['"](\.[^'"]+)['"]/g)) {
      if (!signalGroups(file).length) return []
    }
    // 未识别的通道不能靠同一改动中的其它通道蒙混过关。
    for (const [, channel] of changed.matchAll(/crewdeck:([\w-]+)/g)) {
      if (!signalGroups(channel).length) return []
    }
    const names = signalGroups(changed)
    if (!names.length && header && /interface |function /.test(header)) names.push(...signalGroups(header))
    if (!names.length) return []
    // 分开的改动块至少要有一条共同链路，不能只因为都跟大脑有关就缩小范围。
    common = common ? common.filter(name => names.includes(name)) : names
    if (!common.length) return []
    for (const name of names) found.add(name)
  }
  if (found.size > 1 && ![...found].every(name => brainWiring.has(name))) return []
  return [...found]
}

const packaging = /^(scripts\/(pack-app|make-icon)\.mjs|tests\/(e2e\/pack\.e2e\.ts|fakes\/pack-signing\.mjs)|src\/shared\/mac-signing\.json|assets\/.*|VERSION)$/
const infrastructure = /^(package(-lock)?\.json|.*\.config\.ts|tsconfig\.json|scripts\/test-.*\.mjs|tests\/(test-groups\.mjs|e2e\/helpers\.ts|unit\/(setup|helpers|test-tiers\.test)\.ts|run-tmp.*\.ts))$/
const critical = /^src\/main\/(cleanup|paths|settings|brains\/(sessions|pids)|quota\/(children|store)|tasks\/(processes|scheduler|runner|ledger)|routines\/scheduler|usage\/(ledger|processes|page-process|scan-process|staff-process)|employees\/(store|moved|writer)|clones\/store|memory\/store|provider\/store|api-keys\/(store|vault)|native\/api-keys)\./
const dangerous = /before-quit|will-quit|window-all-closed|quitting|beforeQuit|closeAll|stopAll|scheduleNext|scheduler|shutdown|\.on\(['"]close[d]?['"]|\b(quit|exit|shutdown|kill|killpg|reap|terminate|dispose|spawn|fork)\s*\(|SIG(KILL|TERM|INT)|reclaim|killTree|killGroup|waitGone|shuttingDown|keychain|safeStorage|SecItem|migrat(e|ion)|schemaVersion|钥匙串|数据迁移|进程回收/i

export function impact({ file, hunks = [] }) {
  const src = file.startsWith('src/')
  const names = src ? Object.keys(groups).filter(k => groups[k].source.test(file.slice(4))) : []
  const packCommand = file === 'package.json' && hunks.some(h => /"pack(:[^"]+)?"|pack-app|make-icon/.test(h))
  if (packaging.test(file) || packCommand) return { names: ['pack'], risk: '打包、签名或版本' }
  if (infrastructure.test(file)) return { names, risk: '构建或测试基础设施' }
  if (critical.test(file) || (src && hunks.some(h => dangerous.test(h)))) {
    return { names, risk: '运行、调度、持久化或钥匙串底层' }
  }
  if (wiring.test(file)) {
    const matches = wiringGroups(hunks)
    return matches.length ? { names: matches } : { names, risk: '公共接线跨区或无法归属' }
  }
  if (names.length) return { names }
  if (file.endsWith('.e2e.ts')) {
    const matches = groupsForTest(file)
    return matches.length ? { names: matches } : { names, risk: '未登记的窗口测试' }
  }
  if (/^tests\/unit\/.*\.test\.ts$/.test(file) || (!src && /\.md$/i.test(file) && !file.startsWith('templates/'))) return { names }
  if (/^tests\/fakes\/fake-(agy|claude(-provider)?|codex|dsh)\.mjs$/.test(file)) return { names: ['engines'] }
  return { names, risk: '未识别的文件' }
}
