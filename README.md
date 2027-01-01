<p align="center">
  <img src="docs/images/readme-banner.svg" width="100%" alt="AgentPlus — API settings and model lists for coding agents" />
</p>

<p align="center">Manage API settings and model lists across your coding agents.</p>

<p align="center">
  <a href="https://github.com/cnklpz/AgentPlus/releases/latest"><img src="https://img.shields.io/github/v/release/cnklpz/AgentPlus?style=flat-square&amp;color=5364DA" alt="Latest release" /></a>
  <a href="https://github.com/cnklpz/AgentPlus/releases/latest"><img src="https://img.shields.io/badge/Windows-10%20%7C%2011-5364DA?style=flat-square" alt="Windows 10 / 11" /></a>
  <a href="#install"><img src="https://img.shields.io/badge/macOS-11%2B%20experimental-68708A?style=flat-square" alt="macOS 11+, experimental" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-68708A?style=flat-square" alt="AGPL-3.0-only" /></a>
  <a href="https://github.com/cnklpz/AgentPlus/stargazers"><img src="https://img.shields.io/github/stars/cnklpz/AgentPlus?style=flat-square&amp;color=5364DA" alt="GitHub stars" /></a>
  <a href="https://t.me/AgentPlusGroup"><img src="https://img.shields.io/badge/Telegram-Join%20group-26A5E4?style=flat-square&amp;logo=telegram&amp;logoColor=white" alt="Join the Telegram group" /></a>
</p>

<p align="center">
  <a href="https://agent-plus.org">Website</a> ·
  <a href="https://github.com/cnklpz/AgentPlus/releases/latest"><strong>Download</strong></a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#supported-agents">Supported agents</a> ·
  <a href="#star-history">Star history</a> ·
  <a href="https://t.me/AgentPlusGroup">Telegram group</a>
</p>

<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/codex-dark-en.png">
  <img src="docs/images/codex-en.png" width="100%" alt="AgentPlus main window">
</picture>

## Features

- **Provider library.** Put an API URL and key in once and every agent can use it. There are 21 templates for common providers and coding plans; most need nothing from you but a key.
- **Import links.** A relay's "Import to CC Switch" button (Sub2API, New API…) can fill in the add-provider dialog: paste its link under Providers → Import, or let AgentPlus open `ccswitch://` links (Settings, Windows). See [Import links](#import-links).
- **Move a provider.** Right-click a provider and choose Export to copy it or save it to a file, then right-click in another AgentPlus and choose Import provider to paste it or pick the file. The API key is included as plain text unless you turn that off.
- **Model lists.** Fetch what a provider offers, then choose what each agent shows.
- **Change preview.** Nothing is written until you've looked at the diff, and whatever gets replaced is saved to `~/.agentplus/backups/` first.
- **Local gateway.** Converts between OpenAI Chat, OpenAI Responses and Anthropic Messages, streaming and tool calls included. That's how Claude Code can use a provider that only speaks OpenAI.
- **Usage.** Tokens, requests and cache hit rate from the local logs of Codex, Claude Code, Gemini CLI, OpenCode, ZCode and Hermes. Subscription usage is priced at API rates (prices can come from models.dev), and requests through the local gateway are counted once.
- **Completion notifications.** When an agent finishes a turn, a message goes to Bark, ntfy, Gotify, ServerChan or a webhook, optionally with the reply or a one-line summary.
- **Connection tests.** Latency, plus a real request, so you know the URL, key and model work before you switch.
- **WSL.** Agents inside a WSL distro share the same provider library as Windows.
- **Privacy mode.** `Ctrl+Shift+H` hides keys, service URLs and usernames before a screenshot or a screen share.

Agents can also be restarted from the app. Then there's the command palette (`Ctrl+K`), a tray icon that keeps the gateway running after you close the window, in-app updates that check their own signature, and the interface in English or Chinese.

## Install

Download the latest build from [Releases](https://github.com/cnklpz/AgentPlus/releases/latest).

**Windows 10/11 (x64)** — `AgentPlus_<version>_x64-setup.exe`. The installer isn't code-signed yet, so SmartScreen may warn you on first launch; click *More info → Run anyway*.

**macOS 11+ (experimental)** — `_aarch64.dmg` for Apple silicon, `_x64.dmg` for Intel. Signed with a Developer ID and notarized by Apple since 0.6.7, so it opens without a Gatekeeper warning.

Linux packages aren't available yet.

Updates are checked on startup and installed from *Settings → General → About*.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/providers-en.png" alt="Provider library"></td>
    <td width="50%"><img src="docs/images/codex-models-en.png" alt="Model list"></td>
  </tr>
  <tr>
    <td align="center">The provider library, grouped by API service</td>
    <td align="center">Choosing which models Codex shows</td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/gateway-en.png" alt="Local gateway"></td>
  </tr>
  <tr>
    <td colspan="2" align="center">Gateway traffic, latency and failure rates</td>
  </tr>
</table>

## Supported agents

AgentPlus recognizes 19 agents and reads and writes the following config files:

| Agent | Config |
|---|---|
| Codex (desktop and CLI) | `~/.codex/config.toml`, `models.json` |
| Claude Code | `env` in `~/.claude/settings.json` |
| OpenCode | `~/.config/opencode/opencode.json(c)`, project-level `opencode.json` |
| MiMo Desktop | `~/.config/mimocode/mimocode.jsonc` |
| ZCode | `~/.zcode/v2/provider_config.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| Qwen Code | `~/.qwen/settings.json` |
| Kimi Code | `~/.kimi-code/config.toml` |
| Kilo Code | `~/.config/kilo/kilo.json(c)` |
| CodeBuddy | `~/.codebuddy/models.json` |
| WorkBuddy / WorkBuddy AI | `~/.workbuddy/models.json` / `~/.workbuddy-ai/models.json` |
| Droid (Factory) | `~/.factory/settings.json` |
| Hermes | `$HERMES_HOME/config.yaml` |
| pi | `~/.pi/agent/models.json` |
| OpenClaw | `~/.openclaw/openclaw.json` |
| DeepSeek Harness | `$DSH_HOME/profiles/<profile>/cordis.patch.yml` (`~/.dsh` by default) |
| Antigravity | `~/.gemini/config/mcp_config.json`, `~/.gemini/config/skills` (Google sign-in only: no providers) |
| Trae | Detection only. Custom models live in your account; AgentPlus walks you through adding them by hand |

Only the agents it finds show up in the app. If yours is installed somewhere unusual, point AgentPlus at the folder in *Settings → Agent detection*.

<details>
<summary><b>Codex</b></summary>

- Use a fixed provider ID so past sessions stay visible when you switch API services.
- Save a model list per provider; switching loads it automatically.
- Browse sessions and see why one is hidden. Move a session to another provider (undoable), or copy its `codex resume` command.
- Checks the database, missing files and oversized logs, and backs up before cleaning up.
- Import the official model catalog once you've signed in with ChatGPT.
- Optional UI patches: Fast mode, full model names and a couple of others.

</details>

<details>
<summary><b>Claude Code</b></summary>

- Save a profile per provider; switching writes it into the `env` block of `settings.json`. Configs you wrote by hand can be imported too.
- Set the default model, and which models Opus, Sonnet, Haiku and subagents use.
- APIs on other protocols go through the local gateway, which converts to and from the Anthropic protocol Claude Code expects.
- Turn off nonessential traffic and the Co-Authored-By line in Git commits.

</details>

<details>
<summary><b>OpenCode and Kilo Code</b></summary>

- Manage project-level configs, and see which settings come from the global config.
- Edit the common settings in a form: default model, `small_model`, enabled providers, sharing, auto-update, permissions.
- Providers you logged in with `opencode auth` show up read-only.

</details>

<details>
<summary><b>ZCode and MiMo Desktop</b></summary>

- ZCode: model order, per-model context rules, reasoning display, memory, tray.
- MiMo Desktop: the models built into your account, skill folders, tray behavior, voice feedback.
- Restart either app from AgentPlus.

</details>

<details>
<summary><b>Other agents</b></summary>

- Gemini CLI: switch between profiles. If environment variables or a project's `.env` override the settings, you get a warning.
- Kimi Code and Hermes: only the blocks that changed are rewritten, comments and formatting left intact.
- CodeBuddy: one config for the IDE and the CLI, hot-reloaded within a second.
- WorkBuddy: the China edition and WorkBuddy AI (international) keep separate model lists and show as two agents; WorkBuddy has no hide switch, so hiding a model moves it out of models.json into AgentPlus.
- Droid: the config is re-read before writing, so edits made while Droid is running aren't lost.
- OpenClaw: change a URL or key and the model files it generates per agent are updated too.
- pi: written in the formats pi supports, so an invalid field can't make the file unreadable.
- DeepSeek Harness: providers are edited per profile (`dsh web` or the desktop app); only the changed entries of `cordis.patch.yml` are rewritten, and keys stay in `.credentials.yaml`.
- Antigravity: signs in with a Google account, so there are no providers to edit; AgentPlus manages its MCP servers and skills, and can show its own UI in Chinese while AgentPlus runs (built-in dictionary plus your own entries, through its local debug port; conversations and code are left alone).
- Variable references (`$VAR`, `${VAR}`, `env_key`) are left alone.

</details>

## Import links

AgentPlus opens `agentplus://v1/import?…` links, which take the same query parameters as CC Switch's `ccswitch://v1/import?…` provider links: a site that already has an "Import to CC Switch" button only needs to swap the scheme.

```text
agentplus://v1/import?resource=provider&app=claude&name=My%20Relay&endpoint=https%3A%2F%2Frelay.example.com&apiKey=sk-...&model=claude-sonnet-5
```

- `app`: `claude` (Anthropic), `codex` (OpenAI Responses; include `/v1` in `endpoint`), `gemini`, `opencode`, `openclaw`, `hermes`; anything else is added as an OpenAI Chat-compatible provider. The agent named is ticked in the dialog.
- `name`, `endpoint` (the first of a comma-separated list), `apiKey`, `homepage`, and `model` / `sonnetModel` / `opusModel` / `haikuModel` for the model list. CC Switch's base64 `config` is read too; `usage*` parameters are ignored.
- `agentplus://` links may also set `api` (`responses`, `chat`, `anthropic`, `gemini`) and `models` (comma-separated).

A link only fills in the dialog: nothing is saved until you click Add.

## Building from source

AgentPlus is built on [Tauri 2](https://tauri.app): React and TypeScript in `src/`, Rust in `src-tauri/`. You'll need Bun 1.3+, Node.js 18+, Rust 1.88+ and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

Install dependencies and start the development app:

```bash
bun install
bun run tauri dev
```

Build and run checks:

```bash
bun run tauri build    # Build the installer
bun run check          # Frontend type checks and tests
cd src-tauri && cargo clippy --all-targets && cargo test
```

To preview the interface in a browser with demo data, run `bun run dev`.

## License

[AGPL-3.0-only](LICENSE). Copyright (C) 2026 cnklpz.

For uses outside the AGPL's terms, such as closed-source distribution, contact the author for a commercial license.

## Star history

<a href="https://www.star-history.com/#cnklpz/AgentPlus&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=cnklpz/AgentPlus&amp;type=Date&amp;theme=dark" />
    <img src="https://api.star-history.com/svg?repos=cnklpz/AgentPlus&amp;type=Date" width="100%" alt="AgentPlus star history chart" />
  </picture>
</a>
