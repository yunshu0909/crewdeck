<p align="center"><img src="docs/images/hero.jpg" alt="Crewdeck — An office for your AI employees" width="100%"></p>

<h3 align="center">A new way to work with AI.</h3>

<p align="center"><b>Stop babysitting sessions. Hand the work to AI employees.</b></p>

<p align="center"><b><a href="https://github.com/yunshu0909/crewdeck/releases/latest">Download</a></b> · <a href="#install">Install guide</a> · <a href="README.md">中文</a> · MIT</p>

<p align="center">For Macs with Apple silicon (M1 or later), macOS 13 or newer. The UI is in Chinese.</p>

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
- **Clone it when it's swamped.** Spin up a temporary copy with the same memory and rules, and close it when you're done. (The chief of staff can't be cloned.)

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
- **See what gets used.** The usage page shows how many tokens each employee used, day by day or month by month; the quota page shows how much of your Claude Code, Codex and Antigravity subscriptions is left and when they reset. For DeepSeek Harness, check your provider's dashboard.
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
  记忆/           what it remembers; the essentials live on one long-term page
  对话/           your full conversation history
  例行任务.md     routines: what to do, and when
```

- **New session, new brain or a clone — it's still the same employee.** No re-explaining its duties, methods or memory.
- **It gets to know you.** As it works, it maintains a single long-term page with your rules and corrections, and brings the whole page to every new session. To change or delete anything that was already in the "老板的规矩和偏好" (your rules and preferences) section the day before, it needs your OK first.
- **A daily summary, if you want one.** Turn it on and the employee writes up the previous day overnight, skipping days with no work, then starts new sessions with the three most recent reports. Off by default.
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
- Background jobs spend your quota too, and several can run at the same time.
- You can switch brains once the employee finishes its current turn; background jobs keep running. The new brain gets a one-page handoff; for older details it goes back to the full conversation.
- Each employee's memory is its own, and a session only loads that employee's. They all live on your Mac, though, so one employee can read another's folder when it needs to. Employees handing work to one another isn't built yet.
- You can optionally point Claude Code at third-party models (DeepSeek, Zhipu (GLM), Kimi (Moonshot)). In that case the key is stored on your Mac, the CLI connects to that provider directly and that provider bills you separately. The employee's memory and handoff notes are sent to that provider too, so skip this if that bothers you.
- Crewdeck strips API keys and custom endpoints from the environment when it launches an official CLI, so env-var keys and Bedrock/Vertex setups for Claude aren't supported yet.
- Apple silicon Macs only; it won't run on Intel. The app isn't notarized by Apple, so macOS blocks the first launch once — step 3 under "Install" shows how to allow it.
- The UI, file names and built-in prompts are in Chinese, so employees — including the chief of staff — answer in Chinese until you change their rules.

## Install

**Check your Mac first.** Apple menu → About This Mac: you need an Apple M-series chip and macOS 13 or newer.

**Step 1: install one brain and log in.** Crewdeck has no AI of its own; it runs the official CLIs on your Mac. One is enough — pick the one you already subscribe to. Open Terminal, paste the install line and press Return. When it finishes, close Terminal, open it again and run the login line:

| Brain | Install | Log in |
|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude`, then log in with your subscription |
| Codex | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex login`, then run `codex` |
| Antigravity | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy`, then log in with your Google account |
| DeepSeek Harness | install [Node.js](https://nodejs.org/en/download) (the latest LTS), then `npm i -g @deepseek-ai/dsh` | `dsh web`, then set up your model and key in the page it opens |

Say hello to it — in the web page for DeepSeek Harness, in Terminal for the other three. If it answers, you're set.

**Step 2: download Crewdeck.** On the [latest release page](https://github.com/yunshu0909/crewdeck/releases/latest), get the file ending in `macOS-arm64.zip` (not "Source code"). Double-click to unzip and drag Crewdeck into Applications.

**Step 3: allow the first launch.** The app isn't notarized by Apple, so macOS stops it the first time. The file isn't damaged:

1. Double-click Crewdeck. When macOS says Apple could not verify it, click **Done**, *not* **Move to Trash**.
2. Open System Settings → Privacy & Security, scroll down to Crewdeck and click **Open Anyway**. The button is only there for about an hour after you try to open the app.
3. Click **Open** once more; you may need your login password. After that it opens normally.
4. If macOS asks whether Crewdeck can access your Documents folder, click **Allow**. That's where employee folders are created.

**Step 4: say something.** The chief of staff (总管) is at the top of the sidebar and uses Claude Code by default. If you installed a different brain, switch with the brain button under the composer first. Then describe the employee you need and which brain it should use, e.g. "Hire someone to round up industry news every morning, running on Claude Code." When the draft is ready, click 看一眼 (Review) to check it, then 入职 (Hire). Later on, just tell it when you want to sort employees into departments, remove someone, or bring them back.

**Updates** take care of themselves: while Crewdeck is running it downloads new versions, and swaps them in when you quit. (0.9.22 and earlier need one manual install.)

### Troubleshooting

| What you see | What to do |
|---|---|
| 找不到 Claude Code / 找不到 Codex ("can't find …") | Crewdeck couldn't find that CLI. Install it with step 1, or switch to the brain you do have. 设置 → 大脑接入 (Settings → Brains) shows the status of all four |
| No "Open Anyway" button | Most likely the hour has passed. Double-click Crewdeck again, then go straight back to Settings |
| macOS says the app isn't supported on this Mac | Most likely an Intel Mac or a system older than macOS 13; neither is supported yet |
| Anything else | [Open an issue](https://github.com/yunshu0909/crewdeck/issues) with your macOS version, Crewdeck version and the message you saw |

## Build from source

Only needed if you want to change the code. You'll need a recent Node.js (we develop on Node 26):

```bash
git clone https://github.com/yunshu0909/crewdeck.git
cd crewdeck
npm install
npm run pack:install   # builds Crewdeck.app, signs it locally and copies it to /Applications
```

Prefer not to touch `/Applications`? `npm run pack` puts the app in `dist/`. `npm test` runs the type check, unit tests and UI tests (fake brains, temporary folders — your real employees are never touched).

## Contributing

Issues and pull requests are welcome. Crewdeck is developed locally and this repository is synced once per release, so PRs are not merged with GitHub's "Merge" button: changes we accept ship in the next release with your authorship kept, and we reply on the PR with the version. See [Contributing](docs/CONTRIBUTING.en.md).

## License

[MIT](LICENSE)
