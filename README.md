<p align="center"><img src="docs/images/hero-zh.jpg" alt="Crewdeck · 给 AI 员工的办公室" width="100%"></p>

<h3 align="center">人和 AI，换一种方式协作。</h3>

<p align="center"><b>别再盯着会话了，把事交给 AI 员工。</b></p>

<p align="center"><b><a href="https://github.com/yunshu0909/crewdeck/releases/latest">下载最新版</a></b> · <a href="#安装">怎么装</a> · <a href="README.en.md">English</a> · MIT</p>

<p align="center">苹果芯片的 Mac（M1 及以后），macOS 13 或更新。界面是中文。</p>

---

## AI 已经够强了，卡住的是人和 AI 怎么协作

这两年模型一代比一代强，可人并没有轻松多少。用 Claude Code、Codex 干活，累的常常是人：开一个会话，把背景交代一遍，盯着它跑，判断做完没有，关掉，再开下一个。同时开五个，你就成了五个窗口的调度员。换一家工具，一切从头再来。

问题出在协作的单位上。会话用完就散：它记不住你，接不住长活，也离不开你盯着。

Crewdeck 把这个单位换成**员工**。员工有固定的职责和规矩，记得做过什么；活交给它你就能走开，做完它来找你。大脑还是你电脑上那几家官方命令行，Crewdeck 只在外面加一间办公室。

<p align="center"><img src="docs/images/shift-zh.jpg" alt="以前你盯着一个个会话，现在你带一支 AI 团队" width="100%"></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/main-dark.png">
  <img src="docs/images/main.png" alt="Crewdeck 主窗口：左边是一排员工，中间是和其中一位的对话">
</picture>

## 一、把事交给员工，不用盯着会话

<p align="center"><img src="docs/images/delegate-zh.jpg" alt="以前守着一个窗口等它跑完，现在活在后台跑，你接着说下一件" width="100%"></p>

- **对话不被占住**：几件事同时在后台做，每件到了哪一步，输入框上方的「手上的活」一眼看完。
- **做完它来找你**：你去忙别的，它做完了、要你拿主意、出错停住，都会弹通知。它交回来的是三样：结果、它自己查过什么、你去哪里验收。
- **到点自己开工**：说一句「每天 9 点把日报发我」，它记下来，到点就做。
- **忙不过来就开分身**：临时多一个它，同样的记忆和规矩，用完关掉（总管除外）。

你拍板，它跑腿。哪些事必须先问你，写在它自己的规矩里。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tray-dark.png">
  <img src="docs/images/tray.png" alt="「手上的活」：一位员工同时跟着几件后台的活，每件写着进度">
</picture>

## 二、换工具，不换人

<p align="center"><img src="docs/images/brains-zh.jpg" alt="以前换一家工具从头再讲一遍，现在四个大脑随时换，还是同一个它" width="100%"></p>

Claude Code、Codex、DeepSeek Harness、Antigravity 都接在同一个窗口里，它们只是员工的「大脑」。

- **随时换大脑**：额度用完了，或者出了更强的模型，在输入框下面选一家就换。Crewdeck 从记录里整理出交接要点，新大脑接着干。
- **几家一起用**：员工自己用 Claude Code，把简单的活交给 DeepSeek，把要多想的交给 Codex，还能点名用哪个模型。
- **什么活，配什么大脑**：每位员工各选各的大脑、模型和思考等级。记运动、发日报这类日常的活用普通模型，思考和开发才用旗舰模型，贵的额度只花在值得的事上。
- **用了多少看得见**：用量页按员工、按天、按月看每个人用了多少 token；额度页看 Claude Code、Codex、Antigravity 的订阅还剩多少、几点恢复；DeepSeek Harness 的要去它自己的控制台查。
- **登录和计费照旧**：Crewdeck 只在你电脑上启动各家的官方命令行，不中转流量。原来用订阅的，还是用订阅。

<p align="center"><img src="docs/images/models-zh.jpg" alt="记运动、发日报用普通模型，思考、做开发用旗舰模型" width="100%"></p>

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/brain-dark.png"><img src="docs/images/brain.png" alt="在输入框下面选大脑、模型和思考等级"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/usage-dark.png"><img src="docs/images/usage.png" alt="用量页：按天、按员工看用了多少"></picture></td>
  </tr>
  <tr>
    <td>每位员工各选各的大脑和模型。</td>
    <td>用量页：谁用了多少，一眼看清。</td>
  </tr>
</table>

## 三、记忆跟着员工走

<p align="center"><img src="docs/images/memory-zh.jpg" alt="以前记忆锁在会话里，换一个就忘；现在员工是一个文件夹，知道的都在里面" width="100%"></p>

每位员工是你电脑上的一个文件夹，它知道的都在里面：

```
~/Documents/Crewdeck/员工/研发员工/
  我是谁.md       它管什么、不管什么、哪些事先问你
  方法/           你教它的做事方法
  记忆/           它记下的事，要紧的收在一页「长期要记的」里
  对话/           你们的完整对话
  例行任务.md     到点要做的事
```

- **重开会话、换大脑、开分身，都是同一个它**：职责、方法、记忆不用再交代。
- **越用越懂你**：它边干活边维护一页「长期要记的」，你定过的规矩、纠正过的做法都在里面，每次开工整页带上。「老板的规矩和偏好」那一节里，前一天就有的条目它要改要删，得先请你点头。
- **每天一篇总结**：打开「每日总结」，凌晨它把前一天的事写成日报，那天没干活就不写；下次开工带上最近三篇。默认关着。
- **都是普通文件**：能看、能改、能带走。哪天不用 Crewdeck 了，员工还是你的。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/profile-dark.png">
  <img src="docs/images/profile.png" alt="员工资料：它是谁、它记住的、例行任务、分身">
</picture>

## 三件事，其实是一件事

活能交出去，工具能随便换，记忆不会丢。三件事合起来，人和 AI 的关系就变了：你不再操作一个个工具，你在带一支团队。

## 为什么不自己做一个 AI

让模型读文件、跑命令、管上下文的那一层（Harness），各家已经在做，也在飞快变好。Crewdeck 不重造它，只管员工这一层。所以你在 Claude Code、Codex 里攒下的技能和插件照样能用，各家命令行里出了新模型，员工跟着就能选。

## 用之前要知道

- 员工默认拥有和你在终端里一样的全部权限。要它先问你的事，写进它的规矩。
- Crewdeck 得开着：关窗口没事，员工接着干；退出会打断后台的活，重开后由员工接着安排。例行任务错过了，下次打开补跑一次。
- 后台的活也花你的额度，派几件就能同时做几件。
- 换大脑要等员工手上这一轮说完，后台的活照做。交接给新大脑的是一页要点，更早的细节它会回头翻完整对话。
- 每位员工的记忆是各自的，开工时只带自己的；但它们都在你这台电脑上，需要时能读到别的员工的文件夹。员工和员工之间互相派活还没做。
- 可以给 Claude Code 另接第三方模型（DeepSeek、智谱、Kimi）。这时 Key 存在你本机，由命令行直接连那一家、由那一家单独计费。员工的记忆和交接内容也会发给那一家，介意就别接。
- Crewdeck 启动官方命令行时，会去掉环境变量里的钥匙和自定义地址，所以靠环境变量钥匙或 Bedrock、Vertex 接 Claude 的用法暂不支持。
- 只支持苹果芯片的 Mac，Intel 的装不了。界面和文件名是中文，员工默认也用中文回话，可以在它的规矩里改。
- 安装包没有做苹果公证，第一次打开会被系统拦一次，照下面「安装」第 3 步放行。

## 安装

**先看你的 Mac**：点左上角苹果标志 →「关于本机」，芯片写着 Apple M 几，系统是 macOS 13 或更新，就能装。

**第 1 步：装好一家大脑，并登录。** Crewdeck 自己不带 AI，要用你电脑上的官方命令行。四家里装一家就够，没主意就选你已经有订阅的那家。打开「终端」，粘贴安装那行，回车；装完关掉终端重新打开，再运行登录那行：

| 大脑 | 安装 | 登录 |
|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude`，用订阅账号登录 |
| Codex | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex login`，登录好再运行 `codex` |
| Antigravity | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy`，用 Google 账号登录 |
| DeepSeek Harness | 先装 [Node.js](https://nodejs.org/zh-cn/download)（选最新的 LTS 版），再运行 `npm i -g @deepseek-ai/dsh` | `dsh web`，在打开的网页里填好模型和钥匙 |

跟它说句「你好」（DeepSeek Harness 在网页里说，另外三家在终端里说），它答得上来，这一步就好了。

**第 2 步：下载 Crewdeck。** 到[最新版页面](https://github.com/yunshu0909/crewdeck/releases/latest)，下载名字以 `macOS-arm64.zip` 结尾的那个（别下 Source code）。双击解压，把 Crewdeck 拖进「应用程序」。

**第 3 步：第一次打开，放行一次。** 安装包没有做苹果公证，系统会先拦住，这不是文件坏了：

1. 双击打开 Crewdeck，看到「Apple 无法检查…」这类提示，点「完成」，**别点「移到废纸篓」**。
2. 打开「系统设置 → 隐私与安全性」，往下滚，找到 Crewdeck，点「仍要打开」。这个按钮只在你刚试着打开后的一小时内有。
3. 再点一次「打开」，可能要输开机密码。以后就能直接打开了。
4. 系统问要不要让 Crewdeck 访问「文稿」文件夹，点「允许」。员工的文件夹默认建在那里。

**第 4 步：说第一句话。** 侧栏最上面是总管，它默认用 Claude Code。你装的是另一家，就先点输入框下面的大脑按钮切过去。然后告诉它你想要一个什么样的员工，也说清楚它用哪家大脑，比如「帮我招一个每天早上整理行业新闻的员工，用 Claude Code」。它写好草稿后，点「看一眼」核对，再点「入职」，新员工就来了。以后给员工分部门、删掉谁、再找回来，也跟它说一声就行。

**以后更新**：不用再来下载。Crewdeck 开着时会自己下好新版，你退出时换上。（0.9.22 及更早的版本要手动装一次。）

### 遇到问题

| 看到什么 | 怎么办 |
|---|---|
| 「找不到 Claude Code」「找不到 Codex」 | Crewdeck 没找到那一家。没装就照第 1 步装；装的是别家，就在输入框下面切过去。四家各自的状态在「设置 → 大脑接入」里看 |
| 「隐私与安全性」里没有「仍要打开」 | 多半是过了一小时。再双击打开一次 Crewdeck，马上回来看 |
| 提示这台 Mac 不支持这个应用 | 多半是 Intel 芯片，或系统低于 macOS 13，目前装不了 |
| 别的情况 | [提一个 issue](https://github.com/yunshu0909/crewdeck/issues)，写上 macOS 版本、Crewdeck 版本和看到的提示 |

## 从源码打包

想自己改代码的看这里，只是用的话不需要。要有较新的 Node.js（我们用 Node 26 开发）：

```bash
git clone https://github.com/yunshu0909/crewdeck.git
cd crewdeck
npm install
npm run pack:install   # 打包 Crewdeck.app、本机签名，装进「应用程序」
```

不想动「应用程序」的话，`npm run pack` 会把应用放在 `dist/`。`npm test` 跑类型检查、单元测试和窗口测试（用假大脑和临时文件夹，不碰你真实的员工）。

## 参与贡献

欢迎提 issue 和 PR。Crewdeck 在本地开发，这个仓库按版本同步，所以 PR 不会在 GitHub 上直接点合并：审过、决定收下的改动会进入下一个版本，保留你的作者署名，我们会在 PR 下告诉你收进了哪一版。详见[参与贡献](docs/CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE)
