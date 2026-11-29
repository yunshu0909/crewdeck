<p align="center"><img src="docs/images/hero.jpg" alt="Crewdeck — An office for your AI employees" width="100%"></p>

<p align="center"><b>An office for your AI employees — bring your own Claude Code, Codex and DeepSeek.</b></p>

<p align="center"><a href="README.zh-CN.md">中文</a> · MIT · macOS</p>

---

## AI employees are what comes next

Most of us still use AI as a tool: open it, hand it one task, close it. Tomorrow it won't remember who you are or the rules you agreed on. The next step is employees — on the job for the long run, with written duties and rules, remembering what they've done, starting on schedule and reporting back. You stop operating AI and start leading a team.

Crewdeck is a first step: give every employee a permanent home, so what you set up today is still there tomorrow.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img src="docs/images/chat.png" alt="A GitHub digest employee reporting its morning routine">
</picture>

## Don't rebuild the harness — bring the ones you already use

The layer that lets a model read files, run commands, use tools and manage context — the harness — is what the vendors are building, and it keeps getting better. Building your own means maintaining it forever and relearning how it feels, and the skills, plugins and settings you've built up in Claude Code or Codex don't come along. Subscription quota also usually works only in the vendor's own clients; wiring up a model yourself typically means paying for the API separately.

So Crewdeck doesn't build a harness. It launches the vendors' official CLIs on your Mac, as they are:

- **Login and billing stay the same.** Claude Code and Codex use your existing subscriptions; DeepSeek Harness uses your own API key. Crewdeck doesn't proxy traffic, change endpoints or read your secrets.
- **Switch brains anytime.** Out of quota, or a stronger model just shipped? Pick another CLI from the menu. Crewdeck prepares a handoff from the employee's records and the new brain picks up from there.
- **The window only relays and keeps records.** What needs your sign-off lives in the employee's own rules; Crewdeck never decides for them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/switch-brain-dark.png">
  <img src="docs/images/switch-brain.png" alt="Choosing the brain, model and reasoning level from the composer">
</picture>

## Spend the effort on the employee's workplace

The harness belongs to the vendors; Crewdeck owns the employee layer. Take an employee who sends you a GitHub digest every morning:

- It's a folder under `~/Documents/Crewdeck/员工/`. `我是谁.md` ("who am I") says what it's responsible for and what to ask you first; `记忆/` holds what it remembers; `对话/` is the raw chat history. Plain files you can read, edit and carry anywhere.
- "Send me the digest every day at 9" lives in its `例行任务.md` (routines). Crewdeck sends the prompt on schedule and you get a notification when it's done.
- The digest it hands you opens in a side panel; you can drag screenshots and files straight into the chat.
- Claude Code quota ran out today? Switch to Codex. Its duties, past digests and handoff notes are all still in that folder, and tomorrow's digest arrives as usual.
- Need someone new? Tell the chief of staff what kind of employee you want; it drafts one, you review it, and it joins the team.

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/file-card-dark.png"><img src="docs/images/file-card.png" alt="A delivered Markdown file opened in the side panel"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/routines-dark.png"><img src="docs/images/routines.png" alt="Routines in the employee profile"></picture></td>
  </tr>
  <tr>
    <td>Deliverables open right in the window.</td>
    <td>Routines live in the employee's own folder.</td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hire-dark.png">
  <img src="docs/images/hire.png" alt="The chief of staff drafting a new employee">
</picture>

## Before you start

- Employees run with the same full permissions you have in your terminal; anything they should ask you about first goes in their rules.
- Crewdeck strips API keys and custom endpoints from the environment when it launches a CLI, so env-var keys and Bedrock/Vertex setups for Claude aren't supported yet.
- The first release runs from source, and the UI and file names are in Chinese for now.

## Quick start

You need macOS, a recent Node.js (we develop on Node 26), and at least one of these CLIs installed and logged in:

| Brain | Install | Login |
|---|---|---|
| Claude Code | see [Claude Code docs](https://docs.claude.com/en/docs/claude-code) | `claude` once, log in with your subscription |
| Codex | see [Codex CLI](https://github.com/openai/codex) | `codex login` |
| DeepSeek Harness | `npm i -g @deepseek-ai/dsh` | set up your API key in DeepSeek Harness |

Then:

```bash
git clone https://github.com/yunshu0909/crewdeck.git
cd crewdeck
npm install
npm run pack:install   # builds Crewdeck.app, signs it locally and copies it to /Applications
```

Prefer not to touch `/Applications`? `npm run pack` puts the app in `dist/`. `npm test` runs the type check, unit tests and window tests (fake brains, temporary folders — your real employees are never touched).

Open Crewdeck: a chief of staff is waiting at the top of the sidebar. Tell it what kind of employee you need.

## License

[MIT](LICENSE)
