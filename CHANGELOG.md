# Changelog / 更新日志

Each version gets one section headed `## <version>`. On release, the text of that section becomes the GitHub release notes and is shown in AgentPlus's in-app update prompt, so it is written in both English and Chinese.

## 0.7.2

- 开启「降智自动切换」的定时测试，现在每次都会检测主线路和所有备用线路，并显示每条线路的结果；使用中的线路不一致时，按勾选顺序直接切换到第一条一致的。备用线路每次都会消耗额度

- Scheduled tests with "Switch when downgraded" on now test the main line and all backup lines on every run and show a result for each; when the line in use mismatches, the agent switches straight to the first that matches, in the order picked. Backup lines use some quota on every run

## 0.7.1

- 定时归因测试新增「降智自动切换」：选一条主线路和多条备用线路，使用中的线路检测为其他模型时，按顺序检测备用线路并切换到第一条一致的；检测失败或未归因时不切换。适用于同一时间只用一个供应商的 Agent（如 Codex、Claude Code）
- 定时测试重新排版：新建和编辑改为独立弹窗，任务以卡片列出，结果直接显示「一致」「不一致」或「未归因」
- 供应商可以在不同电脑的 AgentPlus 之间迁移：右键供应商选「导出」，复制或保存为文件，在另一边右键选「导入供应商」。默认包含明文 API Key，可以关掉
- 右键菜单的「粘贴」不再弹出剪贴板权限提示
- 归因测试弹窗点击空白处不再关闭

- Scheduled attribution tests can switch lines by themselves ("Switch when downgraded"): pick a main line and backup lines, and when the line in use answers as another model, the backups are tested in order and the agent moves to the first that matches; failed or uncertain tests never switch. For agents that use one provider at a time, such as Codex and Claude Code
- Scheduled tests have a new layout: adding and editing open a dialog of their own, schedules are listed as cards, and results say Match, Mismatch or Uncertain
- Providers can be moved between AgentPlus installs: right-click one and choose Export to copy it or save it to a file, then right-click in the other and choose Import provider. The API key is included as plain text unless you turn that off
- Paste in the context menu no longer triggers a clipboard permission prompt
- The attribution test dialog no longer closes when you click outside it

## 0.7.0

- ModelTrace 升级到最新指纹库（新增 `gpt-6.3-astra`，共 23 个候选模型），并支持像 Dubias 一样从 GitHub 点击「检查更新」拉取最新指纹库
- 归因测试支持选择请求模型和跨当前 Agent、供应商库及其他 Agent 选择供应商，支持多选进行并发批量测试，并可展开查看每个供应商的实时输出与详细评分；「供应商」页顶部同步增加归因测试入口
- 新增定时归因测试：支持按预设或自定义分钟周期在后台持续巡检（关闭弹窗或最小化到托盘仍照常运行），结果自动记入历史记录并标注「定时」
- 供应商卡片与模型列表行直接显示最近一次定时测试的状态标签（命中概率、疑似替换模型或定时监控中），点击即可打开归因详情；手动测试不占用卡片和列表位置

- Updates ModelTrace to its newest fingerprint bank (adds `gpt-6.3-astra`, 23 candidates) and supports checking for and downloading newer banks from GitHub just like Dubias
- Adds model selection and multi-provider selection (across the current agent, provider library, and other agents) with concurrent batch attribution tests and expandable per-provider live output and scoring details; adds an Attribution test button to the Providers page
- Adds scheduled attribution tests that run on a preset or custom minute interval in the background while AgentPlus stays open (including in the system tray), saving results to History with a Scheduled badge
- Shows the latest scheduled test status directly on provider cards and model list rows (match probability, suspected model mismatch, or active monitoring), clickable to open the test dialog; manual runs are not shown there

## 0.6.10

- 修复 Codex 26.1215 上重启时偶尔报「WebSocket protocol error: Connection reset without closing handshake」：注入时窗口断开连接会自动重新注入
- 当前模型的速度模式里没有 Fast 时，重启结果会提示在哪里打开；Codex 只对速度模式里有 Fast 的模型显示 Fast
- 跟进 Dubias 最新的评分代码，指纹库可以重新从 GitHub 下载（新增 Gemini Helium）
- 导出的诊断日志在 macOS 和 Linux 上不再把本机环境写成 windows

- Fixes restarts on Codex 26.1215 that sometimes failed with "WebSocket protocol error: Connection reset without closing handshake": when the window drops the connection during patching, it is patched again
- When the current model has no Fast among its speed modes, the restart result says where to turn it on; Codex shows Fast only for models that have it
- Follows Dubias's newest scoring code, so its fingerprint bank can be downloaded from GitHub again (adds Gemini Helium)
- Exported diagnostic logs no longer name this machine's environment "windows" on macOS and Linux

## 0.6.9

- 撤回 0.6.7 的「官方登录混用已失效」提示：Codex 日志显示 26.1212 和 26.1215 上混用仍然有效，Codex 页和供应商编辑里不再提示
- Codex 注入改名：「连不上 ChatGPT 时快速启动」改为「启动网络异常优化」，「显示本地插件目录」改为「解锁登录功能」（目前解锁的是插件目录），原有设置保持不变
- 修复「过度」动画下，在弹窗里滚到顶后继续往上滚，弹窗会跳进页面并被截掉一半；展开下拉菜单时滚到边缘，菜单也不再跑偏
- 动画效果的「丰富」一档改名为「过度」
- macOS 安装包经过苹果公证，打开时不再被系统拦下

- Withdraws 0.6.7's "the official sign-in mix no longer works" warning: Codex logs show the mix still works on 26.1212 and 26.1215, so the Codex page and the provider dialog no longer warn about it
- Codex injections are renamed: "Quick start when ChatGPT is unreachable" is now "Startup on network errors", and "Show the local plugin directory" is now "Unlock sign-in features" (for now it unlocks the plugin directory); existing settings are kept
- Fixes dialogs under Excessive animations: scrolling up past the top of a dialog no longer makes it jump into the page and get cut off, and an open dropdown menu no longer slides out of place when scrolling at an edge
- The Rich animation level is renamed Excessive
- The macOS DMG is notarized by Apple, so macOS no longer blocks it on first open

## 0.6.8

- 归因测试新增 Dubias 指纹库，可选只测 ModelTrace、只测 Dubias 或两个都测；Dubias 指纹库点一下即从 GitHub 下载最新版，覆盖 GPT-6.3 Astra 等新模型。右键菜单里的归因测试入口始终显示，下载后仍不支持的模型会给出提示
- 修复 Codex 26.1212 起「滚动优化」失效：现在会去掉复选框、单选、菜单项等控件的合成层；开着「减少动态效果」时，还会停掉加载占位块和提示点的闪烁
- 新增 Codex 注入「连不上 ChatGPT 时快速启动」：ab.chatgpt.com 被墙时，Codex 启动不再在加载画面卡 30 秒
- 新增 Codex 注入「显示本地插件目录」：从 26.1212 起，用自定义供应商时插件页只剩已安装的插件；开启后会重新列出 Codex 本地保存的官方插件目录
- 支持必须安装的更新：发布时可指定最低版本，低于它的安装会弹出「需要更新」提示，即使关闭了启动时检查更新

- The attribution test adds the Dubias fingerprint bank: test with ModelTrace, Dubias or both. One click downloads the latest Dubias bank from GitHub, which covers newer models such as GPT-6.3 Astra. The attribution entry in the context menu is always shown, and a model still unsupported after the download gets a notice
- Fixes "Smoother scrolling" for Codex 26.1212 and later: it now drops the compositor layers of checkboxes, radios, menu items and other controls, and with Reduce motion on it also stops the pulsing loading placeholders and dots
- New Codex injection "Quick start when ChatGPT is unreachable": where ab.chatgpt.com is blocked, Codex no longer sits on its loading screen for 30 seconds at startup
- New Codex injection "Show the local plugin directory": since 26.1212 the plugins page shows only installed plugins with custom providers; turning it on lists the official plugin directory Codex keeps locally again
- Required updates: a release can set a minimum version, and installs older than it get a blocking "Update required" prompt, even with "Check for updates at startup" off

## 0.6.7

- 修复 Codex 26.1212 起注入界面补丁时提示「没找到：Fast」：Fast 选项重新可以注入显示；同时修复该版本下「模型名省略 GPT- 前缀」会让界面代码出错的问题
- 从 Codex 26.1212 起官方登录混用已失效：开着混用时，Codex 页会提示并可一键关闭，编辑供应商时打开混用也会提醒
- 隐私模式下，用量页的 Top 会话不再显示会话标题和 ID，改为按排名显示「会话 1」「会话 2」…

- Fixes "not found: Fast" when patching the UI of Codex 26.1212 and later: the Fast option can be injected again, and "Drop the GPT- prefix" no longer breaks that release's UI code
- The official sign-in mix no longer works since Codex 26.1212: with it on, the Codex page says so and can turn it off in one click, and the provider dialog warns when you turn it on
- In privacy mode, the Usage page's top sessions show "Session 1", "Session 2"… by rank instead of session titles and IDs

## 0.6.6

- 用量统计改版：指标卡对比上一周期的同一时段，横幅按近 7 天预估本月花费；新增费用构成与提示缓存净节省、Top 会话（显示各 Agent 日志里的会话标题）和「星期 × 时段」活跃热力图
- 用量图表可按来源、Agent、模型或 Token 类型分组；明细表可排序、筛选模型并显示每行的变化；快捷范围新增昨天、14 天、本月和上月
- 用量统计支持 Antigravity：读取桌面版和 CLI 的对话记录，按模型折算费用
- 进入用量页时自动在后台从 models.dev 获取价格（超过 1 小时才重新获取），失败时保持原价格
- 内置价格表随版本从 models.dev 更新，新增 Gemini 4 系列、GPT-5.4–5.6 等模型

- The Usage page is reworked: tiles compare with the same stretch of the previous period, a banner projects this month's spend from the last 7 days, and new cards show cost composition with net prompt cache savings, top sessions (titled from each agent's logs) and a weekday × hour activity heatmap
- The usage chart groups by source, agent, model or token type; the breakdown table sorts, filters models and shows each row's change; quick ranges add yesterday, 14 days, this month and last month
- Usage now counts Antigravity, from the desktop app's and the CLI's conversations, priced per model
- Opening the Usage page fetches models.dev prices in the background (again once they are over an hour old) and keeps the current prices if that fails
- Built-in prices are refreshed from models.dev with each release, adding the Gemini 4 family, GPT-5.4–5.6 and more

## 0.6.5

- 修复 Antigravity 2.37 起汉化界面失效：它只有带调试端口启动时才能汉化，现在从 AgentPlus 启动或重启它时会自动带上；没带端口时，状态里会提示在 AgentPlus 里重启一次
- Antigravity 汉化补齐 2.37 新增的约 1200 处文字，覆盖设置、菜单、市场、自动化、内置浏览器、权限和 Agent 步骤
- 用量统计的自定义时间范围可以同时填日期和时间，精确到分钟
- OpenCode、Kilo 中用 API 密钥登录的内置供应商可以转为自定义供应商，之后像其他供应商一样编辑；删除该条目即恢复内置供应商

- Fixes the Chinese UI for Antigravity 2.37 and later, which only works when Antigravity is started with its debug port: starting or restarting it from AgentPlus now passes the port, and the status asks for a restart from AgentPlus when it is missing
- The Antigravity Chinese UI covers about 1,200 more texts added in 2.37: settings, menus, marketplace, automations, built-in browser, permissions and agent steps
- The Usage page's custom range takes a date and a time for each end, down to the minute
- In OpenCode and Kilo, a built-in provider signed in with an API key can be converted to a custom provider and then edited like any other; deleting the entry restores the built-in

## 0.6.4

- 归因测试升级到 ModelTrace v6 指纹库，可测 gpt-6.2-sol、gpt-6.2-astra、gpt-6.1-sol 和 gpt-6.1-terra，候选模型增至 22 个
- 结果直接给出「归因为某模型」或「未能归因」及原因，并显示归于库外来源的概率；不再显示校准系数 β，旧的历史记录照常显示
- 挑战题改用新版措辞，要求的数字个数改为 308–342 个

- The attribution test moves to the ModelTrace v6 fingerprint bank and can test gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-sol and gpt-6.1-terra, for 22 candidates
- Results now say "Attributed to" a model or "No model named" with the reason, and show the share left for a source outside the bank; the calibration β is no longer shown, while older history entries still show theirs
- Challenges use the new wording and ask for 308–342 numbers

## 0.6.3

- 内置模型信息新增 gpt-6.1 和 gpt-6.2；OpenAI 相关预设改为提供 gpt-6.2-sol 和 gpt-6.2-astra
- 用量统计内置 GPT-6 系列的价格，获取不到 models.dev 价格时也能折算费用
- 修复经网关转换协议后缓存写入丢失：Anthropic 上游的缓存写入不再算作普通输入，用量统计按缓存写入计费
- 窗口隐藏或不在前台时，网关状态圆点停止闪烁，系统开启「减少动态效果」时也不再闪烁，降低后台的 GPU 占用

- Adds gpt-6.1 and gpt-6.2 to the built-in model info; the OpenAI presets now offer gpt-6.2-sol and gpt-6.2-astra
- Built-in prices for the GPT-6 family, so the Usage page shows costs even when models.dev prices can't be fetched
- Fixes cache writes being lost when the gateway converts between protocols: an Anthropic upstream's cache writes are no longer counted as plain input, and the Usage page bills them as cache writes
- The gateway's status dot stops pulsing while the window is hidden or in the background, and when the system asks for reduced motion, cutting background GPU use

## 0.6.2

- 用量统计在 WSL 环境下打开更快：日志没有变化时从 1–3 秒缩短到 0.2 秒左右，切换时间范围不再重新读取日志
- 修复在 Windows 和 WSL 之间切换环境后，用量统计要重新解析全部日志

- The Usage page opens faster in WSL: about 0.2 seconds instead of 1–3 when the logs haven't changed, and switching the time range no longer reads the logs again
- Fixes the Usage page parsing every log again after switching between Windows and WSL

## 0.6.1

- 修复选择 WSL 环境后，用量统计读取 OpenCode、ZCode、Hermes 时提示「database is locked」

- Fixes the Usage page reporting "database is locked" for OpenCode, ZCode and Hermes with the WSL environment selected

## 0.6.0

新增用量统计。

- 新增「用量统计」页：汇总 Codex、Claude Code、Gemini CLI、OpenCode、ZCode、Hermes 本机日志里的 token、请求数、折合 API 费用和缓存命中率，可按今天、7/30/90 天、全部或自定义日期查看，按来源、智能体和模型细分
- 本地网关开始记录每个请求的用量和会话；经过网关的请求只在「网关」下计一次，不和日志重复统计
- 订阅（ChatGPT、Claude、Gemini）的用量按 API 价格折算费用：内置官方价，可从 models.dev 获取更多模型的价格，也可以在弹窗里为任意模型设置价格
- 只统计侧边栏显示的 Agent；可在设置里隐藏这个页面
- 各页面标题区统一为标题加一行说明，并精简了说明文字
- 修复 Windows 上 Claude 桌面版自带的 Claude Code 显示「没有找到程序」
- 修复完成通知在会话恢复或同一时刻多条更新时漏发、重复发送
- 修复切换环境时，正在应用的修改可能写入新环境

Adds usage statistics.

- New Usage page: tokens, requests, API-equivalent cost and cache hit rate from the local logs of Codex, Claude Code, Gemini CLI, OpenCode, ZCode and Hermes, for today, 7/30/90 days, all time or a custom range, broken down by source, agent and model
- The local gateway now records each request's usage and conversation; requests through it are counted once, under Gateway, never again from the logs
- Subscription usage (ChatGPT, Claude, Gemini) is priced at API rates: built-in list prices, more models' prices from models.dev, and a dialog to set any model's price
- Only the agents shown in the sidebar are counted; the page can be hidden in Settings
- Every page header is now a title with one line of description, and long descriptions are shorter
- Fixes Claude Code that comes with Claude Desktop on Windows showing "program not found"
- Fixes completion notifications being missed or repeated when a session resumes or several updates share a timestamp
- Fixes changes that were still being applied during an environment switch being written to the new environment

## 0.5.1

适配 Codex 26.1103。

- 修复 Codex 26.1103 上注入界面补丁失败，提示「HTTP error: 500 Internal Server Error」

Adapts to Codex 26.1103.

- Fixes UI patches failing with "HTTP error: 500 Internal Server Error" on Codex 26.1103

## 0.5.0

新增完成通知，并适配 Codex 26.1029。

- 新增「完成通知」页：Codex、Claude Code、OpenCode、ZCode 完成一轮任务后推送消息到 Bark、ntfy、Gotify、Server 酱或 Webhook。通过读取各 Agent 本机的会话记录实现，不改动 Agent 的配置
- 可设置最短用时，用时更短的回合不推送；可选附带回复内容，或用 Agent 或供应商库里的模型把回复总结成一两句话
- 开启后右侧显示监听状态、24 小时和 7 天的推送统计图，以及按 Agent 的完成数
- 托盘右键菜单新增「完成通知」开关
- 推送渠道的 Key 和令牌加密保存，不参与同步
- 设置里的 MCP、技能、插件、Claw 接入、完成通知改为一行复选框，并精简了重复的说明文字
- 修复 Codex 26.1029 改用分块加载界面后界面补丁无法注入

Adds completion notifications and adapts to Codex 26.1029.

- New Completion notifications page: when Codex, Claude Code, OpenCode or ZCode finishes a turn, AgentPlus pushes a message to Bark, ntfy, Gotify, ServerChan or a webhook. It reads each agent's local session records and leaves agent settings unchanged
- A minimum turn length skips shorter turns; the message can include the reply, or a one- or two-sentence summary written by a model from an agent's providers or the provider library
- While on, a side panel shows the watcher's status, 24-hour and 7-day push charts and finished turns per agent
- The tray menu gets a Completion notifications switch
- Channel keys and tokens are stored encrypted and are not synced
- In Settings, the MCP, skills, plugins, Claw bridge and notifications switches become one row of checkboxes, and descriptions that repeated their option's name are gone
- Fixes UI patches failing on Codex 26.1029, which now loads its UI in chunks

## 0.4.8

适配 Codex 26.1021。

- 修复 Codex 26.1021 上注入界面补丁时提示「没找到：隐藏用量提示横幅」

Adapts to Codex 26.1021.

- Fixes UI patches reporting "Not found: Hide usage banners" on Codex 26.1021

## 0.4.7

适配 Codex 26.1016 和 Hermes 0.22。

- 修复 Codex 26.1016 上注入界面补丁时提示「没找到：Fast」
- 修复 Codex 更新数据库后会话页提示「state_5.sqlite 版本是 Some(61)，不是已验证的 55，只读显示」，修复供应商等操作无法使用
- 撤销修复前也会检查数据库版本，版本未验证时不再写入
- 修复 Hermes 0.22 检测不到安装或版本显示为 0.0.0
- 修复 Hermes 0.22 的 config.yaml 因带注释被整体设为只读、无法配置供应商；修改时保留原有注释

Adapts to Codex 26.1016 and Hermes 0.22.

- Fixes UI patches reporting "Not found: Fast" on Codex 26.1016
- Fixes the Sessions page showing "state_5.sqlite is version Some(61), not the verified 55; shown read-only" after Codex updated its database, which blocked provider repair
- Undoing a repair checks the database version too, and no longer writes to an unverified one
- Fixes Hermes 0.22 installs not being detected or showing version 0.0.0
- Fixes Hermes 0.22's commented config.yaml being read-only so providers couldn't be configured; changes now keep its comments

## 0.4.6

适配 Codex 26.1013。

- 修复 Codex 更新后注入界面补丁失败，提示「Message too long」
- 修复 Codex 26.1013 上「隐藏用量提示横幅」提示没找到注入位置
- 修复名称以数字开头的 Codex 供应商被 Codex 报告缺少密钥：新建时环境变量名会加上 AGENTPLUS_ 前缀，编辑已有的供应商时会把密钥移到 Codex 能读取的名字下

Adapts to Codex 26.1013.

- Fixes UI patches failing with "Message too long" after Codex updated
- Fixes "Hide usage banners" not finding where to patch on Codex 26.1013
- Fixes Codex reporting a missing key for providers whose name starts with a digit: new ones get an env variable prefixed with AGENTPLUS_, and editing an existing one moves its key to a name Codex can read

## 0.4.5

Claw 接入大幅增强：新命令、长任务进度、审批模式、桌面会话完成提醒，还能把图片发给 Codex。

- 新命令：/now 把消息直接插入正在进行的这一轮（只发 /now 会把排队的消息发过去），/last 重发上次回复，/queue 查看或清空排队的消息，/stop all 中断全部，/diff 查看会话目录的改动，/cwd 查看目录，/rename 改名，/archive 归档；#编号 /命令 可以对指定会话执行命令，不会再被当成普通消息发给 Codex
- 命令写错时会给出用法或最接近的命令，/help 命令 查看详细说明
- 长任务：运行期间一直显示「正在输入」，满 5 分钟后每 10 分钟发一条进度；页面上可以打开「发送过程消息」，把 Codex 的中间回复也发过来
- 审批模式：/mode ask / auto / full / readonly 设置会话无需询问可以做的事，页面上可以给新会话设默认模式；a编号 现在也覆盖权限申请
- 桌面会话完成提醒（页面开关）：Codex 桌面版或命令行里的会话跑完一轮时，在微信里提醒，发 #编号! 可以接着聊
- 图片：微信里发的图片会和消息一起交给 Codex；只引用消息的一部分时，选中的文字也会带给 Codex
- 动态记录保存 14 天，可以按会话筛选、导出
- 更可靠：发送失败会重试并提示 /last；Codex 报错、无法处理的请求、文件和视频、没有转写的语音都会在微信里说明；重启后第一次回复被微信拒收时，会等你发一条消息后补发
- 修复 macOS 上找不到 Codex 命令行程序、Claw 接入无法启动 Codex 的问题

The Claw bridge gets much more: new commands, progress on long turns, approval modes, notices for desktop sessions, and pictures for Codex.

- New commands: /now adds a message to the running turn (/now alone sends what is queued), /last sends the last reply again, /queue shows or clears queued messages, /stop all stops everything, /diff shows changes in the session's folder, /cwd shows the folder, /rename and /archive; #N /command runs a command for session N instead of sending it to Codex as text
- A mistyped command gets its usage or the closest command; /help command gives details
- Long turns: "typing" stays on, and a progress note comes 5 minutes in and every 10 minutes after; "Send progress messages" on the page also relays Codex's intermediate replies
- Approval modes: /mode ask / auto / full / readonly sets what a session may do without asking, with a default for new sessions on the page; aN now covers permission requests too
- Desktop session notices (a page switch): when a turn finishes in Codex desktop or the CLI, WeChat says so, and #N! continues it
- Pictures sent in WeChat go to Codex with the message; quoting part of a message passes the selected text on
- Activity is kept for 14 days, can be filtered by session and exported
- More reliable: failed sends are retried and point to /last; Codex errors, requests it can't handle, files and videos, and voice without text are reported in WeChat; when WeChat refuses the first reply after a restart, it is sent once you write to the bot
- Fixes the Claw bridge not finding Codex's command-line program on macOS

## 0.4.4

支持 Antigravity，并可以把它自己的界面汉化。

- 新增 Antigravity：检测已安装的版本（1.x 和 2.x 并存时选正在运行或最新的那个），管理它的 MCP 服务器和技能。它只支持 Google 账号登录，没有供应商可以添加
- 汉化 Antigravity 界面：在 Antigravity 页的「其他设置」里打开「汉化界面」。AgentPlus 运行期间，Antigravity 的菜单、按钮和设置会显示成中文，已打开的窗口几秒内生效，不用重启；关闭后恢复英文。对话、代码、终端，以及对话标题、项目名、文件名这些用户起的名字都不会被翻译
- 内置约 2,900 条译文，也可以在「自定义译文」里每行写一条「英文 = 中文」补充或覆盖，{n} 匹配数字，{x} 匹配任意文字

Supports Antigravity, with a Chinese UI for the app itself.

- New agent Antigravity: AgentPlus detects it (picking the running or newest copy when 1.x and 2.x sit side by side) and manages its MCP servers and skills. It signs in with a Google account only, so there are no providers to add
- Chinese UI for Antigravity: turn on "Chinese UI" under "Other settings" on the Antigravity page. While AgentPlus runs, Antigravity's menus, buttons and settings show in Chinese; open windows follow within seconds without a restart, and turning it off restores the English. Conversations, code, terminals and the names users give (conversation titles, projects, files) are never translated
- About 2,900 built-in translations; add or override entries under "Custom translations", one "English = Chinese" per line, with {n} for a number and {x} for any text

## 0.4.3

Codex 模型可以设置速度模式（Fast / Ultrafast）。

- Codex 模型新增「速度模式」字段，可以为每个模型开启 Fast 或 Ultrafast（Codex 26.1007 起支持 Ultrafast），开启的模式会以标签显示在模型列表里。需要上游支持对应档位，否则请求可能报错或仍按标准速度；自定义模型默认不开启
- 模型的右键菜单新增「编辑…」，和双击一样打开编辑窗口

Codex models can set speed modes (Fast / Ultrafast).

- Codex models have a new "Speed modes" field to turn on Fast or Ultrafast per model (Ultrafast needs Codex 26.1007 or later); the modes that are on show as tags in the model list. The upstream must support the tier, or requests may fail or run at standard speed; custom models start with none
- The model right-click menu has a new "Edit…" item, which opens the edit dialog like a double-click

## 0.4.2

适配 Codex 26.1007：「隐藏用量提示横幅」又能隐藏额度用完的提示了。

- Codex 26.1007 起，对话输入框上方的额度提示（如「Codex 和工作使用额度已用完」及随之弹出的重置额度窗口）改由单独加载的脚本显示，原来的补丁拦不到。现在会一并隐藏；更早的 Codex 版本仍用原来的方式

Supports Codex 26.1007: "Hide usage banners" hides the out-of-quota notice again.

- Since Codex 26.1007, the quota notices above the thread composer (such as "You're out of Codex and Work usage" and the reset dialog it opens) come from a separately loaded script the previous patch couldn't reach. They are hidden now too; older Codex releases keep the previous handling

## 0.4.1

适配 Codex 26.1007：界面注入的 Fast 补丁又能用了。

- Codex 26.1007 起，Fast 在界面上和发送请求时分别检查登录方式，非 ChatGPT 登录时选项不显示、请求里也会去掉 Fast。现在两处都会处理，管理员关闭 Fast 的开关照常生效；更早的 Codex 版本仍用原来的方式

Supports Codex 26.1007: the Fast UI patch works again.

- Since Codex 26.1007, Fast checks the sign-in method both in the UI and when sending a request: without ChatGPT sign-in the option is hidden and requests drop Fast. Both are handled now, and the admin switch that turns Fast off still applies; older Codex releases keep the previous handling

## 0.4.0

新增 Claw 接入：通过微信 ClawBot 在手机上和 Codex 会话对话。

- 连接：在「Claw 接入」页面扫码绑定微信，只有扫码的这个微信能使用机器人；登录信息只保存在本机，不参与多设备同步
- 多会话：所有会话共用一个聊天，每个会话有固定编号，机器人的消息都以【#编号 标题】开头。/ls 列出最近的会话，/use 编号 切换，#编号 消息 临时发给某个会话，引用机器人的消息回复会发给那条消息的会话；刚列出列表后直接回编号也能选
- 新建会话：/dirs 列出最近的工作目录，/new 编号 在该目录新建；不写目录时默认用「文档\AgentPlus」，也可以在页面上另选
- 运行：一个会话同一时间只跑一轮，期间发的消息会排队；每轮结束发回最终回答和一行摘要（命令数、改动文件数、用时）。Codex 要执行命令、改文件时会转到微信确认，回复 y编号 允许、a编号 本会话都允许、n编号 拒绝
- 模型：/model 查看和切换会话的模型，/effort 设置推理强度，/model default 编号 修改新会话的默认模型
- Codex 没在运行时，会先在微信里问你是否启动；可能正在 Codex 桌面版里打开的会话会被锁定，避免同时写入
- 连接后页面右侧显示连接状态、本次运行的统计、当前会话的模型和最近的消息；设置 → 界面 里可以隐藏这个页面
- 检查更新和下载失败会记录到诊断日志
- 页面撕纸动画：两列列表也能撕开，收尾时卡片不再闪一下

Adds the Claw bridge: talk to your Codex sessions from WeChat through ClawBot.

- Connect: scan a QR code on the Claw bridge page. Only the WeChat account that scanned can use the bot; its sign-in stays on this device and is never synced
- Sessions: all sessions share one chat. Each has a fixed number and every bot message starts with its tag 【#N title】. /ls lists recent sessions, /use N switches, #N text sends to one session once, and replying to a bot message goes to that message's session; right after a list, a bare number picks from it
- New sessions: /dirs lists recent working folders and /new N starts a session in one; without a folder it uses Documents\AgentPlus, or a folder picked on the page
- Turns: a session runs one turn at a time and queues what you send meanwhile; each turn ends with the final answer and a summary line (commands, files changed, time). When Codex wants to run a command or change files it asks in WeChat: reply yN to allow, aN to allow for the session, nN to decline
- Models: /model shows and switches a session's model, /effort sets the reasoning effort, /model default N sets the model for new sessions
- When Codex isn't running the bot asks before starting it; sessions that may be open in Codex desktop are locked so the two don't write at once
- Once connected, a side pane shows the connection, this run's counters, the current session's model and recent messages; Settings → Interface can hide the page
- Update checks and download failures go to the diagnostic log
- Page tear animation: two-column lists tear apart too, and cards no longer flash at the end

## 0.3.3

支持 WorkBuddy 和 WorkBuddy AI；添加供应商时可以直接从供应商库挑选，粘贴带接口路径的地址会自动去掉路径。

- WorkBuddy：国内版和海外版 WorkBuddy AI 分成两个 Agent 管理自定义模型（改动约 1 秒后生效）。WorkBuddy 没有隐藏开关，隐藏模型会把条目移出 models.json、暂存在 AgentPlus，重新显示时放回；和 CodeBuddy 共用同一个 models.json 时只在一处管理
- 添加供应商：厂商下拉框里新增「从供应商库选择」，可以一次勾选多个，地址和密钥直接取自供应商库；Gemini CLI 也能用
- 地址：粘贴 …/v1/chat/completions、/responses、/messages、/models 或 Gemini 的 :generateContent 这类完整接口地址时，自动去掉接口路径（连同它的参数），不再请求到重复的路径
- 供应商页：Agent 经本地网关转发接入的供应商会显示网关标记，悬停可以看到是哪些 Agent；只统计已启用的转发
- Agent 页的提示默认收成一行，点击展开全部
- 在供应商页添加供应商时，模型列表新增全选和筛选；需要会话 ID 的厂商（OpenCode Zen）会提示开启本地网关
- 名称被截断时悬停显示完整内容；供应商页和历史页的说明文字单独占一行

Adds WorkBuddy and WorkBuddy AI; the add-provider dialog can pick from the provider library, and pasted endpoint URLs lose their endpoint path.

- WorkBuddy: the China edition and WorkBuddy AI (international) are two agents managing custom models, applied in about a second. WorkBuddy has no hide switch, so hiding a model moves its entry out of models.json into AgentPlus and showing it puts it back; a models.json shared with CodeBuddy is managed in one place only
- Add provider: "From provider library" in the vendor dropdown lets you tick several library entries at once, with their address and key taken from the library; Gemini CLI can use it too
- Base URLs: a pasted endpoint URL such as …/v1/chat/completions, /responses, /messages, /models or Gemini's :generateContent loses the endpoint path (and its query), so requests no longer go to the path twice
- Providers page: providers that agents reach through a local gateway forward show a gateway mark, listing those agents on hover; only enabled forwards count
- The notes on an agent page take one line until clicked
- Adding a provider on the Providers page: the model list gets select all and a filter; vendors that need a session ID (OpenCode Zen) suggest turning on the local gateway
- Truncated names show in full on hover; the intros on the Providers and History pages get a line of their own

## 0.3.2

托盘新增单色图标和右键快捷操作；拖动调整 Agent 顺序时，松手后的落位动画更顺滑。

- 托盘图标：设置 → 界面 里可以换成单色图标。Windows 上随 AgentPlus 的主题显示为白色或黑色，显示缩放改变后自动重画；macOS 菜单栏里由系统按菜单栏深浅着色
- 托盘右键菜单（macOS 点菜单栏图标）：可以直接开关本地网关，打开供应商、本地网关、历史与回滚、设置、检查更新和数据目录
- 拖动调整 Agent 顺序：松手后玻璃效果平滑淡出，不再卡顿；拖动的是选中的 Agent 时，它的强调条会重新滑入，图标和强调条不再重播入场动画；切换选中的 Agent 时，强调条跟着选中高亮一起滑过去

Adds a monochrome tray icon and quick actions in the tray menu; a dragged agent lands more smoothly in its new place.

- Tray icon: switch to a monochrome icon under Settings → Interface. On Windows it is white or black to go with AgentPlus's theme and is redrawn when the display scale changes; in the macOS menu bar the system tints it to match
- Tray menu (right-click; on macOS click the menu bar icon): turn the local gateway on or off, and open Providers, Local gateway, History & rollback, Settings, Check for updates or the data folder
- Reordering agents: after a drop the glass fades out smoothly instead of stuttering, and a dragged selected agent's accent bar slides back in rather than its icon and bar replaying their entrance; when you select another agent, the bar slides along with the selection highlight

## 0.3.1

适配 Codex 26.928；已登录 ChatGPT 账号时，获取官方模型列表不用再重启 Codex。

- Codex 26.928：「隐藏用量提示横幅」重新生效。界面补丁现在按 Codex 版本号选用对应的适配，旧版本继续用原来的
- 从 OpenAI 官方获取模型列表：检测到 ChatGPT 账号登录时自动下载并写入，不用重启、不用再登录；下载失败时回到原来的手动步骤，手动步骤里的重启也更快了（不开调试端口）
- 编辑供应商里新增「重新获取内置列表」：Codex 更新后可以重新读取它自带的模型列表。读取的结果保存时才写入 ~/.codex/models.json，取消不会改动；会被移除的模型会列出来并自动取消勾选（以前官方获取的列表可能被较旧的内置列表覆盖掉）
- 设置 → 界面：新增「显示 MCP」「显示技能」「显示插件」开关，关闭后只隐藏对应的页面和标签页，不改动任何配置
- 删除供应商库里的条目时，确认框会列出会因此失去上游的网关转发
- 删除还没应用的模型时先确认，只从待写入的改动里去掉（以前右键菜单会为它排一条删除）
- 底部提示显示在弹窗上层，出现时弹窗会让出位置，不再挡住按钮；获取官方模型列表的卡片变高时会自动滚到可见
- 修复撕碎页面的纸片颜色、技能导入框的占位文字溢出；备用的 Codex 内置列表更新到 26.928

Adapts to Codex 26.928; signed in with a ChatGPT account, getting the official model list no longer needs a Codex restart.

- Codex 26.928: "Hide usage banners" works again. UI patches now pick the adaptation made for the running Codex version; older versions keep theirs
- Get the official model list from OpenAI: with a ChatGPT sign-in, the list is downloaded and written right away, with no restart and no sign-in step; if that fails, the manual steps take over, and their restart is faster (no debug port)
- "Refetch built-in list" in the provider dialog reads the model list built into Codex again after a Codex update. It is written to ~/.codex/models.json only when you save, and Cancel leaves it alone; models it would remove are listed and unticked (an official list used to be replaced by an older built-in one)
- Settings → Interface: "Show MCP", "Show skills" and "Show plugins" switches hide those pages and tabs without changing any config
- Deleting a provider library entry lists the gateway forwards it leaves without an upstream
- Deleting a model that isn't applied yet asks first and only drops it from the pending changes (the context menu used to queue a delete for it)
- Toasts show above dialogs, which make room for them instead of having their buttons covered; the official-list card scrolls into view as it grows
- Fixes the colours of torn-page scraps and the overflowing skill import placeholder; the fallback copy of Codex's built-in list is updated to 26.928

## 0.3.0

新增 MCP 服务器、技能和插件管理，支持 DeepSeek Harness，多设备同步可以选择同步的内容，供应商可以整个删除。

- MCP：新增「MCP 服务器」页和各 Agent 页里的 MCP 标签，可以查看、编辑、开关和在 Agent 之间复制服务器，测试连接，从 ccswitch 链接导入；删除最后一份前会先确认，环境变量和请求头里的密钥会被遮盖
- 技能：新增「技能」页和各 Agent 页里的技能标签，可以复制、删除、开关技能，也可以导入到技能库
- 插件：在 Agent 页里直接开关该 Agent 的插件
- DeepSeek Harness：管理它的供应商、MCP 服务器和插件（桌面版的插件从它的 app.asar 里读取），并且能从 AgentPlus 启动、打开和停止它的网页界面
- 多设备同步：可以选择同步哪些内容，新增同步 MCP 库和技能库；密钥不再以明文写进同步文件
- 供应商：在供应商页的右键菜单和右侧面板里可以删除整个供应商；Agent 页的右键菜单可以撤销待添加或待删除，不能删除时会写明原因
- 侧栏：可以拖动 Agent 图标或按 Alt+方向键调整顺序，右键可以隐藏 Agent；macOS 上窗口隐藏后 AgentPlus 会留在菜单栏
- 网关：流量图每秒刷新，悬停可以在调用次数和 token 之间切换；流式响应逐块直接发出，按转发映射后的模型统计 token，出错状态会按熔断器的标准换线路
- Codex：调试端口改用随机端口，只连本机；检测到放在 .env 之外的密钥会提示，切走登录密钥时移到 .env
- 安全：保存的密钥不会发往另一个主机；诊断日志、历史对比和同步预览里的密钥遮盖得更彻底；写配置前先落盘再替换，读不了的 store 不会被覆盖
- 修复很多细节：同时只允许一次重启、确认框之后的编辑不再丢失、渲染出错后可以恢复、跨盘符移动技能时不再跟随链接等

Adds MCP server, skill and plugin management and DeepSeek Harness support; multi-device sync lets you choose what to sync; a provider can now be deleted as a whole.

- MCP: a new "MCP servers" page and an MCP tab on each agent page to view, edit, switch and copy servers across agents, test a connection and import from ccswitch links; removing the last copy asks first, and secrets in env values and headers are masked
- Skills: a new "Skills" page and a Skills tab on each agent page to copy, delete and switch skills, or import them into a skill library
- Plugins: switch an agent's plugins right from its page
- DeepSeek Harness: manage its providers, MCP servers and plugins (the desktop app's plugins are read from its app.asar), and start, open and stop its web UI from AgentPlus
- Multi-device sync: choose what to sync; the MCP library and the skill library are synced too; keys are no longer written to the sync file in clear text
- Providers: delete a whole provider from its context menu or the panel on the right; the agent page menu can undo a pending add or delete, and says why an item can't be deleted
- Sidebar: reorder agents by dragging their icon or with Alt+arrows, and hide one from its context menu; on macOS AgentPlus stays in the menu bar while its window is hidden
- Gateway: charts refresh every second and flip between calls and tokens on hover; streamed chunks go out in one write, tokens are counted for the model a forward maps to, and failover follows the statuses the breaker counts as faults
- Codex: the DevTools port is random and kept on this machine; keys kept outside .env are reported, and a sign-in key moves to .env when you switch away from it
- Security: stored keys never reach another host; keys are masked more thoroughly in the diagnostic log, history diffs and sync previews; files are flushed before being renamed over the original, and an unreadable store is never overwritten
- Many smaller fixes: one restart at a time, edits made after a confirm dialog are no longer lost, recovery after a render error, moving a skill across drives no longer follows its links, and more

## 0.2.8

使用 Codex 内置模型列表时，不再默认勾选 Codex 自己隐藏的模型。

- Codex 内置列表里有官方内部实验模型（如 gpt-daybreak）和旧模型，Codex 默认不显示它们；以前切到内置列表会全部勾选，让它们出现在选择器里。现在这些模型标为「Codex 默认隐藏」、默认不勾选，需要时可以自己勾上
- 已经勾选了的，在编辑供应商里取消勾选即可

Using Codex's built-in model list no longer ticks the models Codex itself hides.

- Codex's built-in list includes internal experimental models (such as gpt-daybreak) and older ones that Codex doesn't show; switching to the built-in list used to tick them all, putting them in the picker. They're now tagged "Hidden by Codex" and left unticked; tick them if you want them
- If they're already ticked, untick them when editing the provider

## 0.2.7

没有模型目录的 Codex（从旧版本升级、还没生成过 models.json）可以一键使用 Codex 内置的模型列表，并修复 0.2.6 里这一步在部分电脑上失败的问题。

- Codex 的「模型列表」页和编辑供应商对话框里的「使用 Codex 内置模型列表」：用已安装 Codex 自带的模型列表生成模型目录，不需要登录 ChatGPT 账号，也不联网
- 修复部分电脑上提示「Codex 没有列出模型（codex debug models 执行失败）」：现在会依次尝试每个 Codex 程序，都运行不了时直接从程序文件里读取列表，再不行就用 AgentPlus 自带的一份
- 失败原因会写进诊断日志，方便排查
- 生成前会备份 config.toml 和原来的模型目录，可以在「历史与回滚」里还原；AgentPlus 添加的自定义模型会保留

Codex setups without a model catalog (upgraded from an old version, models.json never created) can use the model list built into Codex in one step, and the failure some computers hit with it in 0.2.6 is fixed.

- "Use Codex's built-in model list" on Codex's model list page and in the provider dialog creates the catalog from the list that ships with the installed Codex; no ChatGPT sign-in and no network needed
- Fixes "Codex didn't list its models (codex debug models failed)" on some computers: every Codex program is tried in turn, the list is read straight from the program file when none will run, and AgentPlus's own copy is used as a last resort
- The reason for a failure goes to the diagnostic log
- config.toml and the old catalog are backed up first (restore them from History); custom models added by AgentPlus are kept

## 0.2.6

没有模型目录的 Codex（从旧版本升级、还没生成过 models.json）也能直接用 Codex 内置的模型列表了。

- Codex 的「模型列表」页和编辑供应商对话框里新增「使用 Codex 内置模型列表」：用已安装 Codex 自带的模型列表生成模型目录，不需要登录 ChatGPT 账号，也不联网
- 生成前会备份 config.toml 和原来的模型目录，可以在「历史与回滚」里还原；AgentPlus 添加的自定义模型会保留
- 修复这种情况下编辑供应商时模型列表是空的、也没有内置模型开关的问题

Codex setups without a model catalog (upgraded from an old version, models.json never created) can now use the model list built into Codex.

- "Use Codex's built-in model list" on Codex's model list page and in the provider dialog creates the catalog from the list that ships with the installed Codex; no ChatGPT sign-in and no network needed
- config.toml and the old catalog are backed up first (restore them from History); custom models added by AgentPlus are kept
- Fixes the empty model list, with no built-in list switch, when editing a provider in that case

## 0.2.5

新增模型归因测试，Codex 新建供应商时能直接选好模型列表。

- 模型归因测试：在模型上右键「归因测试」，向已保存的地址（或它经过的网关转发）发送指纹题，看回答最像哪个已知模型；结果按模型保存在历史里。会消耗该供应商的额度
- Codex 添加供应商：模型列表默认使用 Codex 内置模型，可逐个取消勾选；关掉开关后可从地址拉取或手动添加。修复以前拉取后没有任何反应、选的模型也不会保存的问题
- Codex 其他设置：新增「滚动优化」（去掉让长对话滚动卡顿的大量合成层）和「减少动态效果」（与 Codex 自己的设置相同）
- Codex 其他设置 → 本地网关：可以让经过本地网关的请求向模型报告另一个时区
- Hermes：模型右键菜单可「设为默认模型」；没有设置项时不再显示空的「其他设置」
- 填写地址的示例会随接口类型变化（Anthropic、Gemini 不再都显示 /v1）
- 对话框里已经输入过内容时，点背景不会再把它关掉
- 精简添加供应商对话框里的多余说明文字

Adds a model attribution test, and new Codex providers get their model list at once.

- Model attribution test: right-click a model and pick "Attribution test" to send fingerprint challenges to the saved address (or the gateway forward it uses) and see which known model the answers match best; results are kept per model. It uses the provider's quota
- Adding a Codex provider: the model list starts from Codex's built-in models, each of which can be unticked; switch that off to fetch the provider's own models or type them in. Fetching used to do nothing, and the picked models weren't saved
- Codex other settings: new "Smoother scrolling" (drops the hundreds of compositor layers that made long threads stutter) and "Reduce motion" (the same as Codex's own setting)
- Codex other settings → Local gateway: requests through the local gateway can report another time zone to the model
- Hermes: "Set as default model" in the model's right-click menu; the empty "Other settings" tab is gone
- The base URL example follows the API type (Anthropic and Gemini no longer both show /v1)
- A click on the backdrop no longer closes a dialog you've typed in
- Fewer redundant notes in the add-provider dialog

## 0.2.4

可以用中转站的「导入到 CC Switch」按钮添加供应商了。

- 支持导入链接：点中转站（Sub2API、New API 等）的导入按钮，会打开填好地址、API Key 和模型的「添加供应商」对话框，确认后点「添加」才会保存
- 设置 → 导入链接：可以让 AgentPlus 打开 ccswitch:// 链接（仅 Windows），关闭后交还给原来处理它的程序（如 CC Switch）
- 供应商页新增「链接导入」：也可以复制按钮的链接地址粘贴进来
- 从链接打开的对话框会自动拉取一次模型列表
- 新增 agentplus:// 链接，参数与 CC Switch 相同，中转站只要换个协议名就能直接对接（说明见 README）

Providers can now be added from a relay's "Import to CC Switch" button.

- Import links: a relay's import button (Sub2API, New API…) opens the add-provider dialog with the URL, API key and models filled in; nothing is saved until you click Add
- Settings → Import links: let AgentPlus open ccswitch:// links (Windows only); turning it off hands them back to the program that had them (such as CC Switch)
- Providers → Import link: paste the button's link address instead
- A dialog opened from a link fetches the provider's model list once
- New agentplus:// links take the same parameters as CC Switch's, so a relay only needs to swap the scheme (see the README)

## 0.2.3

「过度」动画下被扯坏的页面变成会飘落的碎纸，上下边界都能扯坏，也不会一滑就坏。

- 页面被扯坏时，各块内容撕成锯齿边的碎纸，四散弹开后像纸一样摇摆、翻转着飘落，堆在底部；往反方向滑动，碎纸会飞回原位拼好，按 Esc 立即复原
- 需要先在同一边界完整拉扯回弹 2 次，第 3 次继续用力拉才会扯坏，快速滑一下不会触发
- 滚动到底部往下拉也能扯坏了（以前只有顶部可以）
- 修复碎纸和原位置错位、撕开时卡顿的问题

At the Excessive motion level, a torn page now becomes falling paper scraps; both edges can tear, and one fast swipe no longer does.

- When the page tears, its blocks rip into jagged paper scraps that burst apart, then sway and spin down like paper and pile up at the bottom; scroll the other way to gather them back, or press Esc to restore at once
- The edge must stretch and spring back twice first; only a third hard pull tears it, so a quick swipe never does
- Pulling past the bottom edge can tear the page too (it used to work only at the top)
- Scraps no longer start out of line with the page, and the tear no longer stutters

## 0.2.2

「过度」动画下滚动到边界会被拉扯变形，连续硬拉会把页面扯碎；触控板在边界不再一顿一顿。

- 「过度」动画：滚动到顶部或底部后继续滑，内容像橡皮一样被拉长变形，松手后回弹时会轻微压扁再复原
- 「过度」动画：在同一边界连续拉扯多次后还继续拉，页面会被扯碎，各块内容四散飞开；往反方向滑动可以一点点拼回来，按 Esc 立即复原
- 触控板在滚动边界不再一顿一顿：手指减速时不再被误当成松手而突然弹回
- 设置里「检查更新」的按钮和左侧文字垂直居中

At the Excessive motion level, scrolling past an edge stretches the page, and pulling hard again and again tears it apart; the trackpad no longer stutters at edges.

- Excessive motion: scrolling past the top or bottom stretches the content like rubber, and it springs back with a slight squash
- Excessive motion: keep pulling the same edge several times in a row and the page tears, its blocks flying apart; scroll the other way to gather them back bit by bit, or press Esc to restore it at once
- The trackpad no longer stutters at a scroll edge: fingers slowing down are no longer mistaken for a lift that snapped the stretch back
- The Check for updates buttons in Settings are centred beside their text

## 0.2.1

官方供应商也能测速了。

- 官方内置供应商（如 Codex 的 ChatGPT 账号登录、Claude 官方账号、Gemini CLI 的 Google 登录、OpenCode 的内置供应商）现在也会测速，测的是它们实际连接的官方接口，只计往返时间，不发送账号信息
- 「过度」动画下，开启明文同步 API Key 的全屏警告关闭时也有退出动画

Built-in official providers can be tested for latency too.

- Built-in official providers (such as Codex's ChatGPT sign-in, the Claude official account, Gemini CLI's Google sign-in and OpenCode's built-in providers) now show a latency, measured against the official endpoint they connect to; only the round trip is timed and no account data is sent
- At the Excessive motion level, the full-screen warning for syncing API keys in plain text now plays an exit animation when it closes

## 0.2.0

多设备同步上线：可加密、可自动同步、保留同步记录；macOS 有了菜单栏。

- 多设备同步（侧边栏「多设备同步」）：选一个网盘、NAS 或 U 盘里的文件夹，在设备间同步供应商库和各 Agent 的供应商、模型列表
- 同步密码：可以自己输入，也可以生成随机密钥（能复制或保存为 txt）。设置后同步文件用 AES-256-GCM 加密（密钥由 Argon2id 派生），密码保存在本机，由 Windows 加密保护
- 「同步 API Key」：加密时可以连同 API Key 一起同步，导入的供应商直接可用。没设密码也能开，但会以明文写入，开启前会醒目警告
- 自动同步：可选打开软件时同步、有变更时同步。另一台设备先同步了新内容时，会先提醒你对比导入，不会覆盖
- 同步记录：每次导出都保留一份（最多 5–50 份可选），点一条可以和本机对比并恢复，也可以删除
- macOS：新增菜单栏，有设置（⌘,）、检查更新、各页面和标准的编辑菜单
- 设置说明随选项变化时，新旧文字淡入淡出切换
- 切换动画级别时，页面标题等不再重播入场动画
- 触控板惯性滚动到边缘时，回弹不再卡住，会立即弹回

Multi-device sync is here, with encryption, automatic sync and sync records; macOS gets a menu bar.

- Multi-device sync (Multi-device sync in the sidebar): pick a folder on a cloud drive, NAS or USB stick to sync the provider library and every agent's providers and model lists between devices
- Sync password: type one or generate a random key (copy it or save it as .txt). The sync file is then encrypted with AES-256-GCM (key derived with Argon2id), and the password is kept on this device, protected by Windows
- "Sync API keys": encrypted files can carry the API keys, so imported providers work right away. It also works without a password, but then the keys are written in plain text, after a prominent warning
- Automatic sync: optionally sync when AgentPlus starts and after changes. When another device synced something new first, you're asked to compare and import it instead of it being overwritten
- Sync records: every export keeps a copy (keep 5–50); click one to compare it with this device and restore from it, or delete it
- macOS: a menu bar with Settings (⌘,), Check for Updates, the pages and the standard Edit menu
- Setting descriptions fade between old and new wording when their value changes
- Switching the motion level no longer replays entrance animations such as the page title
- Trackpad momentum no longer holds the overscroll bounce at the edge; it springs back right away

## 0.1.8

提示文字切换有了动画；macOS 改用苹方和系统字体。

- 在设置 → 界面里切换「详细」「简约」提示文字时带动画：「过度」动画下提示从末尾逐字碎裂、逐字显现，「标准」下整段淡入淡出并收起展开，「减弱」下只淡入淡出
- macOS：界面改用系统字体（英文 SF，中文苹方）。以前装了 Office 的 Mac 会用微软雅黑显示界面
- 「Extra」动画级别在英文界面里改名为「Excessive」

Switching hint text now animates; macOS uses PingFang and the system font.

- Switching between Detailed and Brief hint text (Settings → Interface) animates: at Excessive motion the hints shatter and come back character by character, at Standard whole hints fade and fold, at Reduced they only fade
- macOS: the interface uses the system font (SF, with PingFang for Chinese). Macs with Office installed used to show it in Microsoft YaHei
- The "Extra" motion level is renamed "Excessive" in the English interface

## 0.1.7

网关不再接受旧的共用密钥；回滚 Claude Code、Gemini CLI 配置后模型不再变回去；Gemini 供应商可以获取模型列表和测试。

- 网关不再接受旧的共用密钥 `agentplus-gateway`。升级后如果网关页提示有 Agent 还在用旧密钥，点「更新密钥」，否则这些 Agent 连不上网关
- 回滚 Claude Code、Gemini CLI 的配置时，AgentPlus 里的配置档一起恢复，之后再改设置不会又把新模型写回去。这两个 Agent 升级前的旧备份只能手动恢复
- 只改配置档（比如隐藏某个模型）不再生成备份，历史页清爽些
- Gemini 协议的供应商改用 Gemini 原生接口获取模型列表和测试连接（支持分页，被拦截或没有文本的回复会报错）
- 在网关页添加的供应商获取模型列表时，网关内部密钥只留在后端
- macOS：AgentPlus 写入的配置和密钥文件只有自己能读（新文件 0600、数据目录 0700），已有配置保留原来的权限
- 写配置时中断留下的临时文件会自动清理
- 诊断日志：路径里和你用户名开头相同的其他用户名，不再被错当成你的主目录
- Windows 安装程序支持简体中文

The gateway no longer accepts the old shared key; rolling back Claude Code or Gemini CLI configs no longer drifts back to the newer model; Gemini providers can list models and be tested.

- The gateway no longer accepts the old shared key `agentplus-gateway`. If the gateway page says an agent still uses the old key after the update, click "Update keys", or that agent can't connect
- Rolling back a Claude Code or Gemini CLI config also restores its AgentPlus profiles, so the next change no longer writes the newer model back. Backups of these two agents made before this version can only be restored manually
- Editing only profiles (e.g. hiding a model) no longer creates a backup, keeping the history page tidy
- Providers using the Gemini protocol list models and test connections through the native Gemini API (with pagination; blocked or empty replies are reported)
- When you add a provider on the gateway page, the gateway's internal key stays in the backend while models are listed
- macOS: config and key files AgentPlus writes are readable only by you (new files 0600, data folder 0700); existing configs keep their permissions
- Temp files left by an interrupted config write are cleaned up
- Diagnostic log: another user name that merely starts with yours is no longer mistaken for your home folder
- The Windows installer is available in Simplified Chinese

## 0.1.6

适配 Codex 26.924；重启 Agent 更快；更新完成后会提示。

- 适配 Codex 26.924：「隐藏用量提示横幅」重新生效
- 重启 Agent 时结束进程更快（先结束主进程，避免子进程被重新拉起），所有桌面端 Agent 都受益
- Codex 界面注入更快：跳过不含界面脚本的窗口，悬浮窗不再白等，每次重启少等十几秒
- 应用内更新完成、重新打开后，底部提示「已更新到 AgentPlus x.y.z」

Supports Codex 26.924; restarting agents is faster; AgentPlus tells you when an update is done.

- Codex 26.924: "Hide usage banners" works again
- Restarting an agent ends its processes faster (the main process goes first, so child processes aren't relaunched); applies to every desktop agent
- Codex UI patching is faster: windows without UI scripts are skipped and the overlay no longer waits for nothing, saving 10+ seconds per restart
- After an in-app update, AgentPlus shows "Updated to AgentPlus x.y.z" when it reopens

## 0.1.5

修复 Codex 自动更新后 AgentPlus 显示它没在运行的问题；新增诊断日志、启动方式提示和简约提示。

- Codex 自动更新后，AgentPlus 不用重启也能认出新版本和它的运行状态
- 诊断日志（设置 → 通用）：记录报错、网关失败的请求、重启和识别过程，出问题时一键导出分析；只存在本机，写入前去掉密钥、令牌、中转地址、IP、邮箱和路径里的用户名；按保留天数自动清理，最多 50 MB
- 右侧「当前配置」显示 Agent 是否由 AgentPlus 启动；Codex 的界面增强（Fast、完整模型名等）没生效时，会提示在 AgentPlus 里重启 Codex
- 设置 → 界面 → 提示文字：选「简约」后只显示选项名，隐藏说明文字
- 打开 AgentPlus 时各 Agent 同时检测，列表出来得更快
- macOS（实验性）：改进启动 Codex 后要等十几秒才识别到的问题（重启期间不让 AgentPlus 被系统节能挂起；窗口重新显示时立刻检查）。如果还慢，请导出诊断日志反馈

Fixes AgentPlus showing Codex as not running after Codex updated itself; adds a diagnostic log, a launch indicator and brief hints.

- After Codex updates itself, AgentPlus picks up the new version and its running state without a restart
- Diagnostic log (Settings → General): records errors, failed gateway requests, restarts and detection, and exports in one click for analysis. It stays on this computer; keys, tokens, relay addresses, IPs, emails and the user name in paths are removed before writing. Old logs are deleted after the days you choose, 50 MB at most
- The "Current config" panel shows whether the agent was launched by AgentPlus; when Codex's UI enhancements (Fast, full model names…) aren't active, it tells you to restart Codex from AgentPlus
- Settings → Interface → Hint text: "Brief" shows only option names, without descriptions
- Agents are detected in parallel when AgentPlus opens, so the list appears sooner
- macOS (experimental): works on Codex taking 10+ seconds to be detected after it starts (AgentPlus no longer gets napped by the system during a restart, and checks again as soon as its window shows). If it's still slow, please send an exported diagnostic log

## 0.1.3

模型参数智能匹配：添加模型时按模型 ID 自动填上上下文窗口、最大输出、能读的输入类型（图片、PDF 等）、是否推理和工具调用，和 ZCode 的做法类似。OpenCode Go / Zen 模板支持多协议。

- 资料来自内置表（models.dev 上厂商官方的条目）和 models.dev 完整目录（后台每周更新一次）；带厂商前缀、日期后缀的 ID 也能认出来
- 添加模型时边输入边填，标着「自动匹配」，可以再改；编辑已有模型可以点「智能匹配」，只补还空着的项
- 拉取模型后批量添加、编辑供应商时新增的模型、新建供应商或从供应商页推送过去的模型，都会自动带上
- 按各 Agent 自己的字段写入（OpenCode、Kilo、MiMo、pi、OpenClaw、CodeBuddy、Droid、Codex、Qwen Code、Kimi Code）；ZCode 自己会匹配，不插手
- Codex 新增的自定义模型不再照抄别的模型的上下文和「能读图片」
- OpenCode Go / Zen 模板可以多选接口类型，每个模型走它自己的协议；经本地网关时合成一个入口，同一模型优先走不用转换的协议
- OpenCode Go 要求请求带会话 ID：本地网关转发和连通性测试会自动补上
- 本地网关能统计更多供应商的用量（如 Moonshot）
- Agent 图标换成各自的官方标识

macOS（实验性）：修复 Codex、Claude 等 Agent 识别不到的问题，窗口操作改成 Mac 的习惯。

- 按 Bundle ID 识别 App：Codex 现在是 ChatGPT.app（旧的 Codex.app 也认），Claude Desktop（Claude.app）算作已装 Claude Code
- 更新 ZCode、CodeBuddy、Trae、OpenCode、OpenClaw、MiMo Desktop 的 Mac 识别方式
- 补上 pi、Kilo、Hermes、CodeBuddy 命令行版的安装位置；读不到登录 shell 的 PATH 时也会搜 ~/.local/bin、Homebrew 等常见位置
- Mac 上只要默认位置有配置文件，就会显示对应的 Agent
- 窗口：红绿灯按钮在顶栏居中，顶栏不再显示图标和名字；关闭窗口只是隐藏，AgentPlus 留在 Dock 里继续运行（本地网关不中断），点 Dock 图标回来，⌘Q 退出；不再使用菜单栏托盘图标
- 程序名显示为 AgentPlus（原来是小写的 agentplus）

Smart model settings: when you add a model, its context window, max output, input kinds (images, PDFs…), reasoning and tool calls are filled in from its ID, much like ZCode does. The OpenCode Go / Zen templates support several protocols.

- The data comes from a built-in table (the vendors' own entries on models.dev) and models.dev's full catalog (refreshed weekly in the background); IDs with a vendor prefix or a date suffix are recognized too
- In the add-model dialog the settings fill in as you type, marked "Auto-filled", and you can still change them; for an existing model, "Smart match" fills in only what isn't set yet
- Models added in bulk after fetching, models added while editing a provider, and the models of a new provider (or one pushed from the Providers page) get their settings too
- Written in each agent's own fields (OpenCode, Kilo, MiMo, pi, OpenClaw, CodeBuddy, Droid, Codex, Qwen Code, Kimi Code); ZCode matches models itself and is left alone
- New custom Codex models no longer copy another model's context window and image support
- The OpenCode Go / Zen templates let you pick several API types, each model on its own protocol; through the local gateway they share one entry, and a model goes to the protocol that needs no conversion first
- OpenCode Go requires a session ID on every request: the local gateway and the connection test add it
- The local gateway counts token usage for more providers (e.g. Moonshot)
- Agent icons are now each agent's official mark

macOS (experimental): fixes Codex, Claude and other agents not being detected, and makes the window behave the Mac way.

- Apps are matched by bundle ID: Codex is now ChatGPT.app (an older Codex.app still counts), and Claude Desktop (Claude.app) counts as Claude Code
- Updated macOS detection for ZCode, CodeBuddy, Trae, OpenCode, OpenClaw and MiMo Desktop
- Added the install locations of pi, Kilo, Hermes and the CodeBuddy CLI; when the login shell's PATH can't be read, ~/.local/bin, Homebrew and other common folders are still searched
- On macOS, an agent shows up whenever its config exists in the default location
- Window: the traffic lights are centered in the top bar, which no longer shows the icon and name. Closing the window only hides it: AgentPlus stays in the Dock and keeps running (the local gateway included); click the Dock icon to bring it back, press ⌘Q to quit. No menu bar tray icon any more
- The app's process is now named AgentPlus (was lowercase agentplus)

## 0.1.1

新增 macOS 版（实验性，Apple 芯片和 Intel 通用）。

- 识别 /Applications 里的桌面版 Agent 和 PATH 上的命令行版，可重启桌面版
- 使用系统原生标题栏按钮，快捷键显示为 ⌘，在访达中打开文件夹
- 应用没有经过 Apple 公证：首次打开时到「系统设置 → 隐私与安全性」点「仍要打开」；如果提示「已损坏」，在终端运行 `xattr -cr /Applications/AgentPlus.app`
- 还没在真机上充分测试，遇到问题欢迎反馈

Adds a macOS build (experimental, universal for Apple silicon and Intel).

- Finds desktop agents in /Applications and CLIs on PATH, and restarts desktop apps
- Native title bar buttons, ⌘ shortcuts, folders open in Finder
- The app isn't notarized by Apple: on first launch, click "Open Anyway" in System Settings → Privacy & Security. If it says the app is damaged, run `xattr -cr /Applications/AgentPlus.app` in Terminal
- Not yet tested much on real Macs; feedback welcome

## 0.1.0

首个公开版本。

- 供应商库：供应商集中维护，推送到 Codex、Claude Code、OpenCode、ZCode、MiMo Desktop 等 15 个 Agent
- 按 Agent 管理模型选择器里的模型；改动先预览 diff 再写入，写入前自动备份，可一键回滚
- 本地网关：OpenAI Chat / Responses / Anthropic Messages 协议互转，带出错熔断
- Codex 会话管理、健康检查与清理；OpenCode 项目级配置；WSL 环境切换
- 托盘、隐私模式、中英文界面
- 应用内更新：从 GitHub Releases 检查新版本，下载后校验签名再安装

First public release.

- Provider library: keep providers in one place and push them to 15 agents, including Codex, Claude Code, OpenCode, ZCode and MiMo Desktop
- Per-agent model lists; every change is previewed as a diff, backed up before writing and can be rolled back
- Local gateway converting between OpenAI Chat, OpenAI Responses and Anthropic Messages, with an error breaker
- Codex session browser, health check and cleanup; OpenCode per-project config; WSL targets
- Tray icon, privacy mode, Chinese and English UI
- In-app updates: checks GitHub Releases, verifies the installer's signature before installing
