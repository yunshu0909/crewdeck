# Crewdeck 代码仓工程地图（AGENTS.md / CLAUDE.md）

> 本文件与 `CLAUDE.md` 逐字一致，由 `tests/unit/repo-guards.test.ts` 自动守护。开发流照 Shipwright 1.1.1 执行；外层私人需求仓位于主仓上级目录（独立 git worktree 副本不在外层目录内）。

## 1. 产品定位与硬红线
- **Crewdeck**：macOS 桌面 AI 员工办公室（Electron + React + TypeScript）。只在用户已安装登录的官方命令行（Claude Code / Codex / DeepSeek Harness / Antigravity）外加协作壳，**不反代任何产品、不中转请求、不开监听端口、不遥测**。
- **不替用户越权决定**：推送、发版、对外发内容、动用户真实数据或凭证，一律须经用户明确指令。

## 2. 架构边界与冻结大文件（只降不涨）
- 分层：`src/main`（主进程与持久化）、`src/preload`（只暴露白名单桥接）、`src/renderer`（界面组件）、`src/shared`（共享类型契约）。新增 IPC 通道须 `src/main/index.ts`、`src/preload/index.ts`、`src/shared/types.ts` 三处同步。
- **棘轮冻结名单**：`src/main/relay.ts`、`src/main/index.ts`、`src/renderer/App.tsx`、`src/main/brains/dsh.ts` 四个超千行文件已锁定精确行数上限（只许降且缩短后须同步收紧基线，不许涨）；`src/` 下全部未登记源码文件（含 TS/TSX/CSS/原生 Objective-C 等）均不得超过 1,000 行，禁止新建无职责杂物文件。

## 3. 数据隔离与多副本防呆
- **禁裸跑连真数据**：未打包模式（`!app.isPackaged`）必须同时传入两个彼此独立且不触碰真实 `~/Documents/Crewdeck` 与 `~/Library/Application Support/Crewdeck` 的隔离变量 `CREWDECK_HOME` 和 `CREWDECK_STATE`（非测试模式下人工直连须显式设 `CREWDECK_ALLOW_REAL_DATA=1`；见 `src/main/paths.ts` `checkUnpackagedIsolation`）。
- **副本依赖独立**：每个 git worktree 使用独立 `node_modules`（macOS APFS `cp -Rc` 写时复制）与独立构建缓存，禁止软链共用主仓 `node_modules`。

## 4. 检查与分层测试入口
- 秒级快检（类型检查 + 架构/地图/冻结守护）：`npm run check:quick`
- 开发与返修阶段：`npm run typecheck && npm run test:related`（窗口测试统一经 `~/Documents/shipwright-调度/排队跑.py` 排队）
- 合并前完整测一次（审过、跟上主线后才跑）：经 `~/Documents/shipwright-调度/排队跑.py` 加 `--完整 <任务文件夹>` 跑 `npm run test:merge`（结果自动记进任务文件夹），窗口测试分四路、电脑忙时自动退回一路，量卡顿的和打包的最后单独跑（`tests/test-groups.mjs` 的 `alone`）；定版换成 `npm run test:release`。只改文档或单测本身的不开窗口。新增窗口测试须登记 `tests/test-groups.mjs`，由 `tests/unit/test-tiers.test.ts` 递归核对。
- 没过的由入口自动单独重跑 3 遍：有一遍不过，或属于显示和数据不对、退出和关后台程序、本件改到的功能、30 天内第二次的，不放行、当次查清；其余放行并记进不稳名单。`npm run test:flaky` 看名单，查清后加 `-- --clear 编号 --why 查出什么` 划掉，7 天内查清，名单没清完不推 GitHub。

## 5. 核心不变量与汇聚点（摸底必读 · 审核必对）
1. **所有需用户处理的事项必进侧栏「要你做的」且处理后消失**：统一登记于 `src/shared/types.ts`（`BOSS_TODO_LABELS` / `BOSS_TODO_META` / `bossTodoClassName`），由 `src/main/sidebar.ts`、`src/renderer/components/sidebarModel.ts`、`src/renderer/components/Sidebar.tsx` 生产与呈现；守护：`tests/unit/repo-guards.test.ts`、`tests/e2e/api-keys.e2e.ts`。
2. **对话、后台活台账与进度托盘状态一致**：`src/main/relay.ts`、`src/main/tasks/ledger.ts`、`src/main/tasks/progress.ts`；守护：`tests/unit/progress-tray.test.ts`、`tests/unit/tasks-restart-finish.test.ts`、`tests/e2e/progress-tray.e2e.ts`。
3. **换大脑/模型保留工作接续，后台活优先按派活点名模型、未点名按面板选定模型，绝不悄悄回退默认**：`src/main/handoff/build.ts`、`src/main/continuity/prepare.ts`、`src/main/tasks/runner.ts`；守护：`tests/e2e/model-switch-context.e2e.ts`、`tests/unit/v0102-dispatch-model.test.ts`。
4. **应用退出、任务中断与关闭分身后零残留子进程**：`src/main/tasks/processes.ts`、`src/main/tasks/runner.ts`；守护：`tests/unit/task-cleanup-chain.test.ts`、`tests/unit/task-shutdown-reclaim.test.ts`。
5. **密钥明文永不进对话/日志/报错，打码不破坏结构化字段**：`src/main/api-keys/mask.ts`、`src/main/tasks/ledger.ts`；守护：`tests/unit/api-keys.test.ts`。
6. **正式应用零监听网络端口**：`src/main/index.ts`；守护：`tests/unit/no-server.test.ts`、`tests/e2e/no-port.e2e.ts`。

## 6. 更新日志与版本
- 功能分支不在 `更新日志.md` 抢改第一行（写在交活单 `更新日志：` 栏，合并主线时统一写入）；定版同步修改 `VERSION` 与 `package.json`。
