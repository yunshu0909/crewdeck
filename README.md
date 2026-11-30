<p align="center"><img src="docs/images/hero-zh.jpg" alt="Crewdeck · 给 AI 员工的办公室" width="100%"></p>

<p align="center"><b>给 AI 员工的办公室：大脑用各家的，员工是你自己的。</b></p>

<p align="center"><a href="README.en.md">English</a> · MIT · macOS</p>

---

## AI 员工是下一步

今天用 AI，多半是「打开一个工具，交代一件事，关掉」。明天再打开，它不记得你是谁，也不记得昨天定的规矩。下一步是员工：长期在岗，职责和规矩写定，记得做过什么，到点自己开工，做完向你汇报。人从操作 AI，变成带一支 AI 团队。

Crewdeck 是这条路的第一步：先给每位员工一个固定的家，今天交代的事，明天还在。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img src="docs/images/chat.png" alt="GitHub 管理员工按例行任务发来早上的日报">
</picture>

## 不重造 Harness，把你用惯的接进来

让模型读文件、跑命令、调工具、管上下文的那一层（Harness），各家已经在做，也在飞快地变好。自己再造一套，要长期维护，还得重新磨手感；你在 Claude Code、Codex 里攒下的技能、插件和设置也带不过去。另外，订阅额度通常只在官方客户端里能用，自己接模型多半要另付 API 费。

所以 Crewdeck 不做 Harness，只在你电脑上原样启动各家的官方命令行：

- **登录和计费照旧**：Claude Code、Codex 用你现有的订阅；DeepSeek Harness 用你自己的 API 钥匙。Crewdeck 不中转流量、不改地址，也不读取你的密钥内容。
- **随时换大脑**：额度用完了，或者出了更强的模型，在菜单里换一下；Crewdeck 从记录里整理出交接要点，新大脑接着干。
- **窗口只传话、记账**：哪些事要先问你，写在员工自己的规矩里，Crewdeck 不替员工做决定。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/switch-brain-dark.png">
  <img src="docs/images/switch-brain.png" alt="在输入框里选大脑、模型和思考等级">
</picture>

## 把功夫花在员工的工位上

Harness 交给各家，Crewdeck 只管员工这一层。比如一位每天早上发 GitHub 日报的员工：

- 它是 `~/Documents/Crewdeck/员工/` 下的一个文件夹。`我是谁.md` 写它管什么、哪些事要先问你，`记忆/` 是它记下的东西，`对话/` 是原样的聊天记录，都是能看、能改、能带走的普通文件。
- 「每天 9 点发我日报」记在它的 `例行任务.md` 里。到点 Crewdeck 替你开口，它干完弹通知。
- 它交来的日报在窗口右边直接打开；你也能把截图、文件直接拖给它。
- 今天 Claude Code 额度用完了，换成 Codex。职责、往期日报、交接要点都还在这个文件夹里，明天它照常发。
- 想再招一位？跟总管说一句想要什么样的员工，它起草，你过目后入职。

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/file-card-dark.png"><img src="docs/images/file-card.png" alt="交付的 md 在右边打开"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/routines-dark.png"><img src="docs/images/routines.png" alt="资料里的例行任务"></picture></td>
  </tr>
  <tr>
    <td>交付的文件在窗口里直接看。</td>
    <td>例行任务记在员工自己的文件夹里。</td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hire-dark.png">
  <img src="docs/images/hire.png" alt="总管起草新员工">
</picture>

## 用之前要知道

- 员工默认拥有和你在终端里一样的全部权限；要它先问你的事，写进它的规矩。
- Crewdeck 启动命令行时，会去掉环境变量里的钥匙和自定义地址，所以靠环境变量钥匙或 Bedrock、Vertex 接 Claude 的用法暂不支持。
- 第一版要从源码打包运行；界面和文件名目前是中文。

## 快速开始

需要 macOS、较新的 Node.js（我们用 Node 26 开发），以及至少一个装好并登录的命令行：

| 大脑 | 安装 | 登录 |
|---|---|---|
| Claude Code | 见 [Claude Code 文档](https://docs.claude.com/en/docs/claude-code) | 运行一次 `claude`，用订阅登录 |
| Codex | 见 [Codex CLI](https://github.com/openai/codex) | `codex login` |
| DeepSeek Harness | `npm i -g @deepseek-ai/dsh` | 在 DeepSeek Harness 里设好 API 钥匙 |

然后：

```bash
git clone https://github.com/yunshu0909/crewdeck.git
cd crewdeck
npm install
npm run pack:install   # 打包 Crewdeck.app、本机签名，装进「应用程序」
```

不想动「应用程序」的话，`npm run pack` 会把应用放在 `dist/`。`npm test` 跑类型检查、单元测试和窗口测试（用假大脑和临时文件夹，不碰你真实的员工）。

打开 Crewdeck，侧栏最上面是总管。跟它说你想要一个什么样的员工。

## 许可证

[MIT](LICENSE)
