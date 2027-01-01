<p align="center">
  <img src="docs/images/readme-banner-zh.svg" width="100%" alt="AgentPlus — 编程 Agent 的 API 配置和模型列表管理" />
</p>

<p align="center">在一处管理各编程 Agent 的 API 配置和模型列表。</p>

<p align="center">
  <a href="https://github.com/cnklpz/AgentPlus/releases/latest"><img src="https://img.shields.io/github/v/release/cnklpz/AgentPlus?style=flat-square&amp;color=5364DA&amp;label=%E7%89%88%E6%9C%AC" alt="最新版本" /></a>
  <a href="https://github.com/cnklpz/AgentPlus/releases/latest"><img src="https://img.shields.io/badge/Windows-10%20%7C%2011-5364DA?style=flat-square" alt="Windows 10 / 11" /></a>
  <a href="#安装"><img src="https://img.shields.io/badge/macOS-11%2B%20%E5%AE%9E%E9%AA%8C%E6%80%A7%E6%94%AF%E6%8C%81-68708A?style=flat-square" alt="macOS 11+，实验性支持" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-AGPL--3.0-68708A?style=flat-square" alt="AGPL-3.0-only" /></a>
  <a href="https://github.com/cnklpz/AgentPlus/stargazers"><img src="https://img.shields.io/github/stars/cnklpz/AgentPlus?style=flat-square&amp;color=5364DA&amp;label=%E6%98%9F%E6%A0%87" alt="GitHub 星标" /></a>
  <a href="https://t.me/AgentPlusGroup"><img src="https://img.shields.io/badge/Telegram-%E5%8A%A0%E5%85%A5%E4%BA%A4%E6%B5%81%E7%BE%A4-26A5E4?style=flat-square&amp;logo=telegram&amp;logoColor=white" alt="加入 Telegram 交流群" /></a>
</p>

<p align="center">
  <a href="https://agent-plus.org">官网</a> ·
  <a href="https://github.com/cnklpz/AgentPlus/releases/latest"><strong>下载安装</strong></a> ·
  <a href="#截图">界面预览</a> ·
  <a href="#支持的-agent">支持的 Agent</a> ·
  <a href="#star-历史">Star 历史</a> ·
  <a href="https://t.me/AgentPlusGroup">TG 交流群</a>
</p>

<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/codex-dark-zh.png">
  <img src="docs/images/codex-zh.png" width="100%" alt="AgentPlus 主界面">
</picture>

## 主要功能

- **供应商库**：API 地址和密钥填一次，所有 Agent 共用。内置 21 套模板，覆盖常见厂商和编程套餐，多数只要贴一个 Key。
- **导入链接**：中转站（Sub2API、New API 等）的「导入到 CC Switch」按钮可以直接填好添加供应商的表单：在「供应商 → 导入」里粘贴链接，或者让 AgentPlus 打开 `ccswitch://` 链接（设置里开启，仅 Windows）。见[导入链接](#导入链接)。
- **迁移供应商**：右键供应商选「导出」，复制或保存为文件，再到另一个 AgentPlus 里右键选「导入供应商」，粘贴或选择文件。默认包含明文 API Key，可以关掉。
- **模型列表**：拉取供应商提供的模型，再挑出每个 Agent 要显示的那些。
- **改动预览**：没看过 diff 就不会写入，被替换的文件先存到 `~/.agentplus/backups/`，之后随时能还原。
- **本地网关**：在 OpenAI Chat、OpenAI Responses、Anthropic Messages 之间互转，支持流式输出和工具调用。Claude Code 能接只提供 OpenAI 接口的服务，靠的就是它。
- **用量统计**：汇总 Codex、Claude Code、Gemini CLI、OpenCode、ZCode、Hermes 本机日志里的 token、请求数和缓存命中率；订阅用量按 API 价格折算费用（价格可从 models.dev 获取），经本地网关的请求只计一次。
- **完成通知**：Agent 完成一轮任务后推送到 Bark、ntfy、Gotify、Server 酱或 Webhook，可附带回复内容或一两句总结。
- **连接测试**：先测延迟，再发一个真实请求，地址、密钥、模型能不能用，切换之前就知道。
- **WSL**：WSL 发行版里的 Agent 和 Windows 共用同一份供应商库。
- **隐私模式**：`Ctrl+Shift+H` 遮住密钥、服务地址和用户名，截图或共享屏幕之前按一下。

Agent 也能在应用里直接重启。此外还有：命令面板（`Ctrl+K`）、关掉窗口后让网关继续跑的托盘图标、安装前自校验签名的应用内更新，以及中英文界面。

## 安装

从 [发布页](https://github.com/cnklpz/AgentPlus/releases/latest) 下载最新版本。

**Windows 10/11（x64）**：`AgentPlus_<版本>_x64-setup.exe`。安装包还没签名，首次运行时 SmartScreen 可能会拦截，点「更多信息 → 仍要运行」即可。

**macOS 11+（实验性支持）**：Apple 芯片选 `_aarch64.dmg`，Intel 芯片选 `_x64.dmg`。从 0.6.7 起使用 Developer ID 签名并通过 Apple 公证，打开时不会再被 Gatekeeper 拦截。

暂不提供 Linux 安装包。

更新在启动时检查，可在「设置 → 通用 → 关于」中安装。

## 截图

<table>
  <tr>
    <td width="50%"><img src="docs/images/providers-zh.png" alt="供应商库"></td>
    <td width="50%"><img src="docs/images/codex-models-zh.png" alt="模型列表"></td>
  </tr>
  <tr>
    <td align="center">供应商库，按 API 服务分组</td>
    <td align="center">挑选 Codex 里显示哪些模型</td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/gateway-zh.png" alt="本地网关"></td>
  </tr>
  <tr>
    <td colspan="2" align="center">网关的流量、耗时和失败率</td>
  </tr>
</table>

## 支持的 Agent

AgentPlus 能识别 19 个 Agent，读取和写入这些配置文件：

| Agent | 配置文件 |
|---|---|
| Codex（桌面版和 CLI） | `~/.codex/config.toml`、`models.json` |
| Claude Code | `~/.claude/settings.json` 中的 `env` |
| OpenCode | `~/.config/opencode/opencode.json(c)`、项目目录下的 `opencode.json` |
| MiMo Desktop | `~/.config/mimocode/mimocode.jsonc` |
| ZCode | `~/.zcode/v2/provider_config.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| Qwen Code | `~/.qwen/settings.json` |
| Kimi Code | `~/.kimi-code/config.toml` |
| Kilo Code | `~/.config/kilo/kilo.json(c)` |
| CodeBuddy | `~/.codebuddy/models.json` |
| WorkBuddy / WorkBuddy AI | `~/.workbuddy/models.json` / `~/.workbuddy-ai/models.json` |
| Droid（Factory） | `~/.factory/settings.json` |
| Hermes | `$HERMES_HOME/config.yaml` |
| pi | `~/.pi/agent/models.json` |
| OpenClaw | `~/.openclaw/openclaw.json` |
| DeepSeek Harness | `$DSH_HOME/profiles/<配置档>/cordis.patch.yml`（默认 `~/.dsh`） |
| Antigravity | `~/.gemini/config/mcp_config.json`、`~/.gemini/config/skills`（只支持 Google 账号登录，没有供应商可管） |
| Trae | 仅支持识别。自定义模型保存在账号里，需要按 AgentPlus 给出的步骤手动添加 |

列表里只会出现检测到的 Agent。装在非常规位置的话，可以在「设置 → Agent 识别」中指定目录。

<details>
<summary><b>Codex</b></summary>

- 固定供应商 ID，切换 API 服务后历史会话仍然可见。
- 模型列表按供应商保存，切换时自动加载。
- 浏览历史会话，查看某个会话为什么被隐藏。会话可以迁移到别的供应商（支持撤销），也可以复制 `codex resume` 命令。
- 检查数据库、缺失文件和过大的日志，清理前自动备份。
- 用 ChatGPT 登录后可以导入官方模型目录。
- 可选界面补丁：Fast 模式、显示完整模型名等。

</details>

<details>
<summary><b>Claude Code</b></summary>

- 每个供应商保存一套配置，切换时写进 `settings.json` 的 `env`。自己手写的配置也能导入进来。
- 设置默认模型，以及 Opus、Sonnet、Haiku 和子代理分别用哪个模型。
- 其他协议的 API 走本地网关，由它转换成 Claude Code 使用的 Anthropic 协议。
- 可以关掉非必要流量，以及 Git 提交里的 Co-Authored-By 署名。

</details>

<details>
<summary><b>OpenCode 和 Kilo Code</b></summary>

- 支持项目级配置，并标出哪些设置继承自全局配置。
- 常用设置用表单改：默认模型、`small_model`、启用的供应商、分享、自动更新、权限。
- 通过 `opencode auth` 登录的供应商只读显示。

</details>

<details>
<summary><b>ZCode 和 MiMo Desktop</b></summary>

- ZCode：模型顺序、各模型的上下文规则、思考过程显示、记忆、托盘。
- MiMo Desktop：账号内置的模型、技能目录、托盘行为、语音反馈。
- 两个应用都能从 AgentPlus 里直接重启。

</details>

<details>
<summary><b>其他 Agent</b></summary>

- Gemini CLI：多套配置之间切换。环境变量或项目里的 `.env` 覆盖了当前设置时，会给出提示。
- Kimi Code 和 Hermes：只重写有改动的配置块，注释和格式原样保留。
- CodeBuddy：IDE 和 CLI 共用一份配置，改完一秒内热加载。
- WorkBuddy：国内版和海外版 WorkBuddy AI 各有一份模型列表，分成两个 Agent 显示；WorkBuddy 没有隐藏开关，隐藏模型会把它移出 models.json、暂存在 AgentPlus。
- Droid：写入前重新读一遍配置，Droid 运行期间做的改动不会被覆盖。
- OpenClaw：地址或密钥变了，它为各 Agent 生成的模型文件会一起更新。
- pi：按 pi 支持的格式写入，无效字段不会让整个文件读不出来。
- DeepSeek Harness：按配置档（`dsh web` 或桌面版）编辑供应商；`cordis.patch.yml` 只重写改动的条目，密钥保存在 `.credentials.yaml`。
- Antigravity：用 Google 账号登录，没有供应商可编辑；AgentPlus 管理它的 MCP 服务器和技能，并能在 AgentPlus 运行期间把它自己的界面汉化（内置词典加自定义译文，经它的本地调试端口生效；对话和代码内容不动）。
- 配置里的 `$VAR`、`${VAR}`、`env_key` 等变量引用会原样保留。

</details>

## 导入链接

AgentPlus 能打开 `agentplus://v1/import?…` 链接，参数和 CC Switch 的 `ccswitch://v1/import?…` 供应商链接相同：已经有「导入到 CC Switch」按钮的网站只要换掉协议名即可。

```text
agentplus://v1/import?resource=provider&app=claude&name=My%20Relay&endpoint=https%3A%2F%2Frelay.example.com&apiKey=sk-...&model=claude-sonnet-5
```

- `app`：`claude`（Anthropic）、`codex`（OpenAI Responses，`endpoint` 要带 `/v1`）、`gemini`、`opencode`、`openclaw`、`hermes`；其他值按 OpenAI Chat 兼容接口添加。表单里会勾选对应的 Agent。
- `name`、`endpoint`（逗号分隔时取第一个）、`apiKey`、`homepage`，以及组成模型列表的 `model` / `sonnetModel` / `opusModel` / `haikuModel`。也会读取 CC Switch 的 base64 `config`；`usage*` 参数忽略。
- `agentplus://` 链接还可以带 `api`（`responses`、`chat`、`anthropic`、`gemini`）和 `models`（逗号分隔）。

链接只负责填表：点「添加」之前不会保存任何内容。

## 从源码构建

AgentPlus 基于 [Tauri 2](https://tauri.app)：前端是 `src/` 下的 React + TypeScript，后端是 `src-tauri/` 下的 Rust。需要 Bun 1.3+、Node.js 18+、Rust 1.88+ 和 [Tauri 系统依赖](https://tauri.app/start/prerequisites/)。

安装依赖并启动开发环境：

```bash
bun install
bun run tauri dev
```

打包与检查：

```bash
bun run tauri build    # 生成安装包
bun run check          # 前端类型检查和测试
cd src-tauri && cargo clippy --all-targets && cargo test
```

运行 `bun run dev` 可以在浏览器里用演示数据预览界面。

## 许可证

[AGPL-3.0-only](LICENSE)。Copyright (C) 2026 cnklpz。

如需在 AGPL 条款之外使用（例如闭源分发），请联系作者获取商业授权。

## Star 历史

<a href="https://www.star-history.com/#cnklpz/AgentPlus&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=cnklpz/AgentPlus&amp;type=Date&amp;theme=dark" />
    <img src="https://api.star-history.com/svg?repos=cnklpz/AgentPlus&amp;type=Date" width="100%" alt="AgentPlus Star 历史曲线" />
  </picture>
</a>
