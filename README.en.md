<p align="center"><img src="docs/images/hero.jpg" alt="Crewdeck — An office for your AI employees" width="100%"></p>

<h3 align="center">A new way to work with AI.</h3>

<p align="center"><b>Stop babysitting sessions. Hand the work to AI employees.</b></p>

<p align="center"><a href="README.md">中文</a> · MIT · macOS</p>

---

## The models are good enough. How we work with them isn't.

Models keep getting stronger, yet the person at the keyboard isn't any less busy. With Claude Code or Codex, you're the one who ends up worn out: open a session, explain the background, watch it run, decide whether it's done, close it, open the next. Run five at once and you've become a dispatcher for five windows. Switch tools and you start over.

The problem is the unit of collaboration. A session is disposable: start a new one and you have to bring it up to speed again. It can't see a long job through, and it can't go on without you watching.

Crewdeck makes that unit an **employee**. An employee has standing duties and rules and remembers what it has done. You hand it the work and walk away; it comes back to you when it's done. The brains are still the official CLIs on your Mac — Crewdeck just builds the office around them.

<p align="center"><img src="docs/images/shift.jpg" alt="Before: you babysit sessions. Now: you lead an AI crew." width="100%"></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/main-dark.png">
  <img src="docs/images/main.png" alt="The Crewdeck window: your employees on the left, a conversation with one of them in the middle">
</picture>

## 1. Hand the work to an employee instead of watching a session

<p align="center"><img src="docs/images/delegate.jpg" alt="Before: stuck watching one window. Now: it runs in the background while you move on." width="100%"></p>

- **Keep chatting.** Several jobs run in the background at once, and the "On its plate" tray (手上的活) above the composer shows where each one stands.
- **It comes back to you when it's done.** While you're off doing something else, you get a notification when it finishes, needs a decision, or stops on an error. What it hands back is three things: the result, what it verified on its own, and where you can check it yourself.
- **It starts on schedule.** Say "send me the daily report every day at 9"; it writes that down and runs it on time.
- **Clone it when it's swamped.** Spin up a temporary copy with the same memory and rules, and close it when you're done.

You make the calls; it does the legwork. Anything it must check with you first is written into its own rules.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tray-dark.png">
  <img src="docs/images/tray.png" alt="The &quot;On its plate&quot; tray: one employee tracking several background jobs, each with its progress">
</picture>

## 2. Change the tool, not the teammate

<p align="center"><img src="docs/images/brains.jpg" alt="Before: new tool, explain everything again. Now: four brains, one employee." width="100%"></p>

Claude Code, Codex, DeepSeek Harness and Antigravity all plug into the same window. To an employee, they're just interchangeable brains.

- **Switch brains anytime.** Out of quota, or a stronger model just shipped? Pick another one under the composer. Crewdeck prepares a handoff from the employee's records and the new brain picks up from there.
- **Use several at once.** An employee running on Claude Code can pass simple jobs to DeepSeek and the ones that need more thinking to Codex — and name the exact model.
- **The right brain for each job.** You choose a brain, model and reasoning level for each employee. Workout logs and daily reports run on an everyday model; thinking and coding get the flagship. Your expensive quota goes only where it's worth it.
- **See what gets used.** The usage page shows how many tokens each employee used, day by day; the quota page shows how much of each subscription quota is left and when it resets.
- **Login and billing stay the same.** Crewdeck only launches the vendors' official CLIs on your Mac and doesn't proxy traffic. If you were on a subscription, you still are.

<p align="center"><img src="docs/images/models.jpg" alt="Workout logs and daily reports: everyday model. Thinking and coding: flagship model." width="100%"></p>

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/brain-dark.png"><img src="docs/images/brain.png" alt="Choosing the brain, model and reasoning level under the composer"></picture></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/usage-dark.png"><img src="docs/images/usage.png" alt="The usage page: how much each employee used, day by day"></picture></td>
  </tr>
  <tr>
    <td>Choose a brain and model for each employee.</td>
    <td>The usage page shows who used how much.</td>
  </tr>
</table>

## 3. Memory stays with the employee

<p align="center"><img src="docs/images/memory.jpg" alt="Before: memory trapped in a session. Now: each employee is a folder you own." width="100%"></p>

Every employee is a folder on your Mac, and everything it knows is inside:

```
~/Documents/Crewdeck/员工/研发员工/      (employees / dev engineer)
  我是谁.md       who am I: what it owns, what it doesn't, what to ask you first
  方法/           methods you've taught it
  记忆/           what it remembers
  对话/           your full conversation history
  例行任务.md     routines: what to do, and when
```

- **New session, new brain or a clone — it's still the same employee.** No re-explaining its duties, methods or memory.
- **It gets to know you.** Tell it "remember this" and it does; correct how it works once and it does it that way next time.
- **Plain files.** Read them, edit them, take them with you. If you stop using Crewdeck, the employees are still yours.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/profile-dark.png">
  <img src="docs/images/profile.png" alt="An employee's profile: who it is, what it remembers, its routines and clones">
</picture>

## Three things that add up to one

Work you can hand off, tools you can swap, memory that doesn't get lost. Together they change the relationship: you stop operating tools and start leading a team.

## Why we don't build our own AI

The layer that lets a model read files, run commands and manage context — the harness — is something the vendors already build, and it's improving fast. Crewdeck doesn't rebuild it; it only handles the employee layer. So the skills and plugins you've built up in Claude Code or Codex keep working, and once a vendor's CLI lists a new model, your employees can use it.

## Before you start

- Employees run with the same full permissions you have in your terminal. Anything they should ask you about first goes in their rules.
- Crewdeck has to stay running. Closing the window is fine — employees keep working. Quitting interrupts background jobs, and the employee picks them back up after you reopen. A routine that was missed runs once the next time you open it.
- Background jobs spend your quota too, and every job you hand off starts right away.
- You can switch brains once the employee's current turn and its background jobs have stopped. The new brain gets a one-page handoff; for older details it goes back to the full conversation.
- Each new session starts with the 20 most recent memories. Older ones stay in the folder; ask the employee to look them up when needed.
- Each employee's memory is its own — Crewdeck never hands one employee's memory to another. Employees handing work to one another isn't built yet.
- You can optionally point Claude Code at third-party models (DeepSeek, Zhipu (GLM), Kimi (Moonshot)). In that case the key is stored on your Mac, the CLI connects to that provider directly and that provider bills you; those chats don't carry the employee's memory or handoff, and can't run background jobs or routines.
- Crewdeck strips API keys and custom endpoints from the environment when it launches an official CLI, so env-var keys and Bedrock/Vertex setups for Claude aren't supported yet.
- For now you build it from source, on macOS only. The UI, file names and built-in prompts are in Chinese, so employees — including the chief of staff — answer in Chinese until you change their rules.

## Quick start

You need macOS, a recent Node.js (we develop on Node 26), and at least one of these CLIs installed and logged in:

| Brain | Install | Login |
|---|---|---|
| Claude Code | see [Claude Code docs](https://docs.claude.com/en/docs/claude-code) | run `claude` once and log in with your subscription |
| Codex | see [Codex CLI](https://github.com/openai/codex) | `codex login` |
| DeepSeek Harness | `npm i -g @deepseek-ai/dsh` | set up your model and key in DeepSeek Harness |
| Antigravity | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | run `agy` once and log in with your Google account |

Then:

```bash
git clone https://github.com/yunshu0909/crewdeck.git
cd crewdeck
npm install
npm run pack:install   # builds Crewdeck.app, signs it locally and copies it to /Applications
```

Prefer not to touch `/Applications`? `npm run pack` puts the app in `dist/`. `npm test` runs the type check, unit tests and UI tests (fake brains, temporary folders — your real employees are never touched).

Open Crewdeck: the chief of staff (总管) is waiting at the top of the sidebar, and it uses Claude Code by default. If you installed a different CLI, switch its brain under the composer first, then tell it what kind of employee you need.

## Contributing

Issues and pull requests are welcome. Crewdeck is developed locally and this repository is synced once per release, so PRs are not merged with GitHub's "Merge" button: changes we accept ship in the next release with your authorship kept, and we reply on the PR with the version. See [Contributing](docs/CONTRIBUTING.en.md).

## License

[MIT](LICENSE)
