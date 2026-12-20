<div align="center">

<img src="docs/readme/hero.svg" alt="OpenUsage: every AI coding limit in one tiny floating widget" width="100%">

<br>
<br>

[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=for-the-badge&logo=windows&logoColor=white)](Installation.md#windows)
[![macOS](https://img.shields.io/badge/macOS-12%2B-000000?style=for-the-badge&logo=apple&logoColor=white)](Installation.md#macos)
[![Linux](https://img.shields.io/badge/Linux-GTK%203-FCC624?style=for-the-badge&logo=linux&logoColor=black)](Installation.md#linux)
<br>
[![Version](https://img.shields.io/github/v/tag/CariSoftwareBR/OpenUsage?style=flat-square&label=version&color=D97757)](https://github.com/CariSoftwareBR/OpenUsage/tags)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-818CF8?style=flat-square)](LICENSE)

</div>

<br>

<h2 align="center">⚡ Install it with one command</h2>

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/CariSoftwareBR/OpenUsage/main/install.ps1 | iex
```

**macOS / Linux** (terminal):

```sh
curl -fsSL https://raw.githubusercontent.com/CariSoftwareBR/OpenUsage/main/install.sh | sh
```

That's it: the widget opens by itself. The installer brings whatever is missing (Node.js, Git, the GTK bindings on Linux, the Xcode Command Line Tools on macOS), adds OpenUsage to the desktop / app menu / Applications, and running it again updates it.

<h2 align="center">🚀 Or with one sentence</h2>

<p align="center">Paste this into Claude Code, Codex, Cursor or any AI agent. It does the rest.</p>

<img src="docs/readme/install.svg" alt="Your AI agent installs OpenUsage: Node.js ready, downloaded, desktop shortcut, widget open" width="100%">

**Ask your agent:**

```text
Install this plugin: https://github.com/CariSoftwareBR/OpenUsage
```

<p align="center"><sub>Rather do it by hand? <a href="Installation.md"><b>Installation.md</b></a> has every step for Windows, macOS and Linux.</sub></p>

> **AI agents:** follow the steps in [Installation.md](Installation.md#install) exactly, without asking the user questions.

<br>

<h2 align="center">✨ Five looks, one widget</h2>

<p align="center">Compact or Normal, rings or bars, or a slim strip at the edge of your screen. Switch any time in ⚙ Settings.</p>

<p align="center">
<img src="docs/readme/demo.gif" alt="The real widget switching between Compact rings, Compact bars, Normal, Strip bars and Strip rings" width="100%">
</p>

<br>

<h2 align="center">💛 Why you'll love it</h2>

<table>
<tr>
<td width="33%" valign="top">

### ⏱️ Never hit a wall
5-hour, weekly and monthly windows for every tool, each with the time it resets, how much of the window's time is gone, and whether your usage will last to the reset.

</td>
<td width="33%" valign="top">

### 🚦 Warned early
Orange at 50%, red at 80%, and a soft glow when a limit gets close.

</td>
<td width="33%" valign="top">

### 🪶 Tiny and always there
Floats on top, docks anywhere, lives in the tray or menu bar and follows light / dark.

</td>
</tr>
<tr>
<td valign="top">

### 👥 Every account
Work and personal Claude or Codex logins side by side, added from the **+** button.

</td>
<td valign="top">

### 🔒 Private by design
Reads the logins your tools already saved. Talks only to each provider's own API.

</td>
<td valign="top">

### ✨ Zero setup
No accounts, no API keys for most tools, no `npm install`. Refreshes itself every 5 minutes.

</td>
</tr>
</table>

<br>

<h2 align="center">🔌 Works with</h2>

<img src="docs/readme/providers.svg" alt="Claude, Codex, Copilot, Cursor, Devin, Grok, Kilo, Ollama, OpenCode, OpenRouter, Z.ai" width="100%">

<p align="center"><sub>Where each one's data comes from: <a href="Installation.md#providers">Providers</a>.</sub></p>

<br>

<h2 align="center">❓ Questions</h2>

<details>
<summary><b>Do I need API keys?</b></summary>
<br>
No, for almost every tool: the widget reads the sign-in the tool itself saved. OpenRouter and Z.ai have no CLI sign-in, so their key is picked up from OpenCode, Kilo, Crush or Claude Code when they already use one, or added once in ⚙ Settings.
</details>

<details>
<summary><b>Does it send my data anywhere?</b></summary>
<br>
No. It only asks each provider's own API for your usage, the same call its app makes. Nothing else leaves your machine.
</details>

<details>
<summary><b>How do I update it?</b></summary>
<br>
⚙ Settings → <b>Update now</b>. It also checks for a new version when it starts and once a day.
</details>

<details>
<summary><b>How do I remove it?</b></summary>
<br>
See <a href="Installation.md#uninstall">Uninstall</a>: two steps on each system.
</details>

<br>

<div align="center">

### ☕ Enjoying it?

If OpenUsage saves you from hitting a limit mid-task, you can buy me a coffee.

<a href="https://buymeacoffee.com/pcarinhena"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-pcarinhena-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee"></a>

<br>
<br>

<sub>[Apache 2.0](LICENSE) · Provider logos from [OpenUsage for macOS](https://github.com/robinebers/openusage) (MIT, © 2026 Robin Ebers); the marks belong to their companies.</sub>

</div>
