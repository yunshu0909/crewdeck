import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'

export const REPO = fileURLToPath(new URL('../..', import.meta.url))
export const MAIN = path.join(REPO, 'out', 'main', 'index.js')
export const PRELOAD = path.join(REPO, 'out', 'preload', 'index.cjs')
export const FAKE_CODEX = path.join(REPO, 'tests', 'fakes', 'fake-codex.mjs')
export const FAKE_DSH = path.join(REPO, 'tests', 'fakes', 'fake-dsh.mjs')
export const FAKE_CLAUDE = path.join(REPO, 'tests', 'fakes', 'fake-claude.mjs')
export const FAKE_AGY = path.join(REPO, 'tests', 'fakes', 'fake-agy.mjs')

/** 等假大脑起好、回第一句：电脑忙时光起进程、开会话就可能超过默认等待。只给「该出现」的等待用，「不该出现」的别用。 */
export const BRAIN_UP = { timeout: 30_000 }

/** 软件自己 8 秒收提示、10 秒强制停下或收起查询：等过了头，正常的那条路坏了也会被兜底盖住。这些断言单独钉在 5 秒，不跟默认等待放宽。 */
export const BEFORE_FALLBACK = { timeout: 5_000 }

export const tmp = (tag: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crewdeck-e2e-${tag}-`))

/** 假大脑的进程记号放在测试临时根目录外面、按「这次测试」分文件夹：临时文件夹删掉也还找得到。 */
export const fakeBrainsDir = () => {
  const base = process.env.CREWDECK_TMP_BASE ?? os.tmpdir()
  const run = path.basename(process.env.CREWDECK_RUN_TMP ?? `crewdeck-run-${process.pid}-adhoc`)
  return path.join(base, '.crewdeck-test-brains', run)
}

export interface Launched {
  app: ElectronApplication
  page: Page
  root: string
  state: string
  logs: string[]
  dshHome: string
  fake: { log: string; mark: string; read: () => Array<Record<string, unknown>> }
}

/** 起构建好的 Crewdeck：窗口不显示，数据根和状态目录都是临时的。 */
export async function launch(
  opts: { root?: string; state?: string; theme?: 'light' | 'dark'; fakeDir?: string; env?: Record<string, string>; executablePath?: string; entry?: string; args?: string[] } = {}
): Promise<Launched> {
  const root = opts.root ?? tmp('root')
  const state = opts.state ?? tmp('state')
  const fakeDir = opts.fakeDir ?? tmp('fake')
  const fakeLog = path.join(fakeDir, 'log.jsonl')
  const mark = path.join(fakeDir, '标记')
  fs.mkdirSync(mark, { recursive: true })
  const codexHome = path.join(fakeDir, 'codex-home')
  fs.mkdirSync(codexHome, { recursive: true })
  fs.mkdirSync(path.join(fakeDir, 'home'), { recursive: true })
  // 假的「你的 DeepSeek Harness 目录」：只有一个凭据文件占位（Crewdeck 只看它在不在）
  const dshHome = path.join(fakeDir, 'dsh-yours')
  fs.mkdirSync(dshHome, { recursive: true })
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), 'placeholder: true\n')
  const app = await electron.launch({
    // 打包好的 Crewdeck.app：直接起它自己的程序，不带入口文件（它用包里的）
    ...(opts.executablePath ? { executablePath: opts.executablePath, args: opts.args ?? [] } : { args: [opts.entry ?? MAIN, ...(opts.args ?? [])] }),
    env: {
      ...process.env,
      CREWDECK_TEST: '1',
      CREWDECK_HOME: root,
      CREWDECK_STATE: state,
      CREWDECK_THEME: opts.theme ?? 'light',
      CREWDECK_BRAIN_CODEX: FAKE_CODEX,
      CREWDECK_BRAIN_DSH: FAKE_DSH,
      CREWDECK_BRAIN_CLAUDE: FAKE_CLAUDE,
      CREWDECK_BRAIN_AGY: FAKE_AGY,
      FAKE_AGY_SESSIONS: path.join(fakeDir, 'agy-sessions'),
      FAKE_CLAUDE_SESSIONS: path.join(fakeDir, 'claude-sessions'),
      CREWDECK_DSH_HOME: dshHome,
      FAKE_LOG: fakeLog,
      FAKE_MARK_DIR: mark,
      FAKE_BRAIN_PIDS: fakeBrainsDir(),
      CODEX_HOME: codexHome,
      // 家目录也换成临时的：测试不碰你电脑上的真实文件（全局技能之类只在临时家目录里找）
      HOME: path.join(fakeDir, 'home'),
      ...(opts.env ?? {})
    }
  })
  const logs: string[] = []
  app.process().stderr?.on('data', (d) => logs.push(String(d)))
  const page = await app.firstWindow()
  await page.waitForSelector('.app')
  const read = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [])
  return { app, page, root, state, logs, dshHome, fake: { log: fakeLog, mark, read } }
}

/** 从主窗口侧栏点「设置」：已经开着就返回原来那个窗口，没开就等新窗口出来。 */
export async function openSettings(L: Pick<Launched, 'app' | 'page'>): Promise<Page> {
  const existing = L.app.windows().find((p) => !p.isClosed() && p.url().includes('settings.html'))
  if (existing) {
    await L.page.getByRole('button', { name: '设置', exact: true }).click()
    return existing
  }
  // 先挂上「等新窗口」再点，免得窗口建出来得比等待还快
  const next = L.app.waitForEvent('window', { predicate: (p) => p.url().includes('settings.html') })
  await L.page.getByRole('button', { name: '设置', exact: true }).click()
  const settings = await next
  await settings.waitForSelector('.sw-win')
  return settings
}

export function seedEmployee(root: string, folder: string, config: Record<string, unknown>, whoami: string, lines: unknown[] = []): string {
  const dir = path.join(root, '员工', folder)
  fs.mkdirSync(path.join(dir, '对话'), { recursive: true })
  fs.mkdirSync(path.join(dir, '记忆'), { recursive: true })
  fs.writeFileSync(path.join(dir, '员工.json'), JSON.stringify(config, null, 2))
  fs.writeFileSync(path.join(dir, '我是谁.md'), whoami)
  if (lines.length) fs.writeFileSync(path.join(dir, '对话', '0001.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return dir
}

export const config = (over: Record<string, unknown> = {}) => ({
  格式: 1,
  名字: '演练员工',
  头衔: '试做一件小事',
  主脑: 'codex',
  能换成: ['dsh'],
  权限档: '原样',
  工作目录: '{根}/演练项目',
  ...over
})

export const logLines = (dir: string) => {
  const f = path.join(dir, '对话', '0001.jsonl')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : []
}

/** A candidate brain is a draft until a model is selected and applied. */
export async function confirmBrainSwitch(page: Page, model = '$default'): Promise<void> {
  await page.getByLabel('切换模型', { exact: true }).selectOption(model)
  await page.locator('.brain-pop').getByRole('button', { name: /^切换到 / }).click()
  await page.locator('.brain-pop').waitFor({ state: 'hidden' })
  // 按下就收起了：等胶囊不再写「正在切到」才算换完
  await expect(page.locator('.comp .brain')).not.toContainText('正在切到', BRAIN_UP)
}

/** 弹窗收起了详情，保留对实际程序、计费、模型和等级的核对。 */
export async function demoBadge(page: Page) {
  return page.evaluate(async () => (await window.crewdeck.runtime('演练员工')).大脑)
}

/** 员工资料面板三页分流（#138）：切到某一页再找里面的块。 */
export async function profileTab(page: Page, name: '上下文' | '资料库' | '设置') {
  await page.getByRole('complementary', { name: '员工资料' }).getByRole('tab', { name, exact: true }).click()
}

/** 员工问你问题的那张卡（展开着的）。 */
export const askCard = (page: Page) => page.locator('.ask-card:not(.min)')

/** 选一项，再点「发送」。 */
export async function answerAsk(page: Page, option: string): Promise<void> {
  await askCard(page).getByRole('radio', { name: option, exact: true }).click()
  await page.locator('.ask-go').click()
}
