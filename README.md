<!-- stack-readme:masthead -->
<div align="center">

<h1>opencode-auto-title</h1>

<p><strong>OpenCode V2 自动标题插件：默认复用原生 title 调用、不新增模型请求，也可切换自定义 OpenAI 兼容模型；桌面与终端统一把会话命名为「图标 对象｜目标」。</strong></p>

<p><a href="#modes"><strong>核心模式</strong></a> &nbsp;·&nbsp; <a href="#titles"><strong>标题格式</strong></a> &nbsp;·&nbsp; <a href="#quick-start"><strong>快速开始</strong></a> &nbsp;·&nbsp; <a href="#boundaries"><strong>边界与安全</strong></a> &nbsp;·&nbsp; <a href="#compatibility"><strong>升级兼容</strong></a> &nbsp;·&nbsp; <a href="#development"><strong>开发</strong></a></p>

<!-- stack-readme:metadata -->
<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-eab308?style=flat-square" alt="许可证 · MIT"></a>
  <img src="https://img.shields.io/badge/OpenCode-V2.6.7-3776ab?style=flat-square" alt="OpenCode V2.6.7">
  <img src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-0.9.7-16a34a?style=flat-square" alt="版本 · 0.9.7">
</p>

</div>
<!-- stack-readme:masthead:end -->

<!-- stack-readme:hero:start -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/stack-readme/hero-dark.svg">
    <img width="960" src="assets/stack-readme/hero.svg" alt="首图：原始消息「帮我排查登录接口 500 错误，重点看鉴权中间件，只回复收到，不要改代码」经自动标题命名为「🔍 登录接口 500｜鉴权中间件排查」。标题被拆成图标、对象、目标三段，并标出本地零额外调用、自定义模型、桌面与终端统一、手动标题受保护。">
  </picture>
</p>
<!-- stack-readme:hero:end -->

<a name="modes"></a>

## 核心模式

| 模式 | 标题如何生成 | 模型调用与成本 |
| --- | --- | --- |
| **本地（默认）** | 复用 OpenCode 原生 `title` 调用，只把系统提示替换为更短的分段格式；子会话从首条消息本地提取标题。 | 不新增模型请求；不轮询、无后台任务。 |
| **自定义大模型** | 调用你配置的 OpenAI 兼容 `/chat/completions`；失败自动回退原生标题。 | 首轮、子会话、预览、重新命名各 1 次请求；开启任务结束更新后，每个新任务完成再评估 1 次，由自定义服务计费。 |

- **自定义配置**：在设置页填写模型 URL（完整 `/chat/completions` 或 Base URL，如 `https://api.openai.com/v1`）、API Key（可选）、模型 ID 和推理强度（原生下拉：关闭 / 低 / 中 / 高；关闭省略，其余发送对应的 `reasoning_effort`）。它独立于当前会话模型；未写协议时远端默认 HTTPS、回环地址默认 HTTP。
- **任务结束时更新标题**（自定义模式，`autoUpdate` 默认开）：每个新任务完成调用 1 次。进度仍按「上次评估后新增」判定，不重复评估旧任务；送给模型的不再只有最后一轮，而是一份有界的**滚动会话方向简报**：最多 12 个已评估任务的紧凑里程碑（用户意图 + 最终回复摘要），加上最近 4 轮对话的原文窗口（最多 3000 字符）。提示词要求看多轮主线、用统一的上位主题概括；后续轮次比早期任务更能代表当前方向，长或反复出现的早期旧主题在被新方向取代后不得主导标题，同一主线的追问、细节补充优先 `KEEP`。每轮成功评估（保持或改名）会更新里程碑；上下文压缩移除旧原文、甚至旧进度锚点后，已保存的里程碑仍在，旧版没有摘要时会从当前活动上下文回填，不增加模型调用。进度继续用已评估的用户消息 ID 标记，旧版进度按活动上下文自动迁移；过长、重复或照抄报错串的标题会被收紧。本地模式不做语义级自动更新。
- **手动标题受保护**：后台自动流程只改自动标题，手动改过的标题不会被覆盖；清空标题或回退为 `New session - …` / `Child session - …` 后重新接管。Antigravity 等外部派发器创建会话时预置的任务名算临时标题，不是人工改名，自定义模式任务结束照常评估。
- **设置页其他入口**：「标题预览」用已保存设置检查效果（本地零调用格式化，自定义调用 1 次模型）；「最近决策」保留最近 200 次已改 / 未改 / 失败记录，含前后标题、触发原因、时间与会话标识，每页 5 条；「模型消耗」按今日 / 近 7 天 / 近 30 天 / 全部查看；「恢复默认」移除配置覆盖并清除系统钥匙串中的 API Key。多个工作区的插件实例串行合并写入决策与消耗记录，不会用旧内存快照覆盖彼此的新记录。

<a name="titles"></a>

## 标题格式与图标速查

两种模式共用同一套格式：**`图标 对象｜目标`**（全角 `｜`）。总长不超过 30 字符，建议 14–22；对象写具体主题（2–6 个汉字或 1–2 个英文词），目标写要完成的动作或结果（2–6 个汉字或 1–3 个英文词），两段不重复、只保留一个主任务。原始报错、异常名、日志、路径和蛇形标识会先概括成自然主题，不直接照抄。本地零调用规范化不会硬套「要点梳理」，而会按产品 / 语言前缀、连接词或句尾动作词拆成对象｜目标，并把长蛇形标识转为可读短主题，例如 `sw-license offline issuance CLI` → `💻 sw-license｜Offline Issuance`；仍由插件管理的旧版误规范化标题会在重新加载后自动修正，手动标题不受影响。自定义模式沿用同一套格式要求与本地解析兜底。

| 图标 | 主题 | 示例 |
| --- | --- | --- |
| 💻 | 编码 / 修复 / 重构 | `💻 WebSocket 重连｜Bug 修复` |
| 🏗️ | 架构 / 设计 / 规划 | `🏗️ 多租户权限｜模型设计` |
| 🔍 | 调研 / 排查 / 诊断 | `🔍 登录接口 500｜鉴权中间件排查` |
| 🧪 | 实验 / 测试 / 验证 | `🧪 重试策略｜实验验证` |
| 📝 | 文档 / 写作 / 整理 | `📝 安装说明｜文档整理` |
| 📊 | 报告 / 分析 / 总结 | `📊 本月进展｜汇报材料` |
| 📚 | 学习 / 教程 | `📚 TypeScript 泛型｜学习笔记` |
| 💬 | 日常 / 其他 | `💬 日常对话｜简短寒暄` |

<a name="quick-start"></a>

## 快速开始

### 让 Agent 安装

```text
请把当前仓库安装为 OpenCode V2 插件并启用：
1. 必要时先创建 ~/.config/opencode/plugins，将仓库软链为其中的 opencode-auto-title（先备份同名旧项，无需改 opencode.json）。
2. 提醒我到 设置 → 扩展 → 插件 启用「会话自动命名」，并允许插件声明的 server-rpc 与 secrets 能力。
3. 打开 设置 → 会话自动命名，或在输入框运行 /auto-title。
```

### 手动安装

1. 在仓库根目录执行。OpenCode 自动发现插件目录，无需修改 `opencode.json`；若目标已存在，先移走备份：
   ```sh
   mkdir -p "$HOME/.config/opencode/plugins"
   ln -s "$PWD" "$HOME/.config/opencode/plugins/opencode-auto-title"
   ```
   不想用软链时，可用一行 `rsync` 同步副本（之后每次更新重新执行）：`rsync -a --delete --exclude node_modules --exclude tests --exclude .git ./ "$HOME/.config/opencode/plugins/opencode-auto-title/"`。
2. 桌面端打开 **设置 → 扩展 → 插件**，找到「会话自动命名」并启用或点「重新加载」。首次启用会按文件 SHA-256 请求信任，插件声明能力为 `server-rpc` 与 `secrets`（用于把 API Key 写入系统钥匙串）；修改插件文件后需重新确认。
3. 打开 **设置 → 会话自动命名**，或在输入框运行 `/auto-title`；终端 TUI 同样输入 `/auto-title`。

### 第一次验证

新建会话并发送第一条消息，标题应变成 `图标 对象｜目标`（例如 `🔍 登录接口 500｜鉴权中间件排查`）。本地模式不会在任务结束时做语义级自动更新；需要手动整理旧会话时，在 TUI 输入 `/auto-title` →「重新命名会话…」，自定义模式下该操作会优先调用已保存的自定义模型。

<a name="boundaries"></a>

## 关键边界与安全

- **密钥**：桌面端把自定义模型 API Key 存入系统钥匙串（macOS Keychain / Windows Credential Manager / Linux Secret Service），服务端只在内存持有，不写插件存储、日志或 RPC 返回值（只报告 `apiKeySet`）；系统钥匙串不可用或纯 TUI 时改用环境变量 `OPENCODE_AUTO_TITLE_API_KEY`。Key 上限 2560 UTF-8 字节。
- **网络**：带 Key 的请求只允许 HTTPS 或本机回环 HTTP，回环 IPv4 必须是严格完整的 `127.0.0.0/8` 四段地址，并拒绝重定向。
- **用量隐私**：「模型消耗」只统计插件发起的自定义模型请求，不含本地零调用复用或 OpenCode 自身其他调用；响应带 `usage` 时记录实际 token，否则按字符估算并标注，只保存每日聚合数字，不保存草稿、密钥或逐条请求内容。
- **自定义范围与本地状态**：仅支持 OpenAI 兼容 `/chat/completions`，费用由自定义模型服务计费；用于生成标题的会话摘录会发送到该端点，请按对话数据的保密要求选择可信服务。插件会在本地 KV 的会话状态中保存有限的滚动方向里程碑（已评估轮次的短摘录，最多 12 条、2500 字符，自动裁剪，人工改名会清空），不写入决策记录或日志。
- **实验接口**：GUI 与 `experimental.idle` hook 属 OpenCode V2 实验接口；其他宿主面会在运行时按需探测，降级边界见[升级兼容策略](#compatibility)。

<a name="compatibility"></a>

## 升级兼容策略

- **已验证宿主**：OpenCode 2.6.7（`@opencode/plugin` 2.6.7；插件清单声明 `contract = "1.22"`，已安装宿主随附的 GUI 类型声明为 contract 1.23）。`peerDependencies` 保持 `>=2.6.7 <3.0.0`：2.x 内靠运行时探测与降级降低接口漂移的影响，3.0 仍需真实升级复验后才放宽范围。当前版本已实测桌面设置页、最近决策分页与刷新，以及 TUI `/auto-title` 菜单。
- **服务端探测与存储**：启动时探测 `storage.get/set/remove`、`location.directory`、`session.get/context/update/list/hook`、`event.subscribe`、`rpc.register`。完整存储保留宿主读写错误语义；只有存储缺失或不完整时才退回进程内存并记录告警（设置仅本次进程有效、不落盘）。`location.directory` 缺失时禁用当前工作区的标题自动化并记录告警。`session.get/context/update/list` 仍是标题读写与统计的业务依赖，不在可选降级范围内；若未来宿主移除这些核心能力，需要适配后使用。
- **hook 与 RPC 形状**：`title`、`experimental.idle`、事件订阅、RPC 各自独立注册，缺失或失败只关闭对应能力；无 `session.hook` 或某个 hook 被拒绝时不阻断其他 hook、RPC 与存储初始化。RPC 定义兼容 `@opencode/plugin/rpc` 的命名空间导出、默认导出和直接 `define`，不可用时只是不注册 RPC（依赖它的桌面设置页与 TUI 菜单不可用）。hook 与 RPC 的清理句柄都兼容函数或 `{ dispose }` 对象。标题 hook 不再假定 `event.system` 一定是数组，结构变化时保留宿主原生请求，让原生标题调用继续兜底。
- **桌面端与 TUI 端**：`gui/compat.ts` 在 `plugin.defineWindow` 回调开头核对实际用到的 `ctx` 原语及 `Server/Toast/Layout/Tabs/Menu/Secrets` 方法，且兼容函数形态的宿主服务代理；GUI 契约不匹配时只禁用本插件的桌面窗口并写 `[opencode-auto-title]` 告警。TUI 菜单单独检查 `client.rpc`、`keymap.layer`、`ui.toast.show` 与 `dialog.alert/select/prompt`，缺失时只跳过 `/auto-title` 菜单，不影响服务端自动命名。
- **升级复验**：改动后运行 `npm run check`（当前为类型检查 + 61 项单测，含可调用代理宿主、核心接口缺失与各 hook/RPC 独立降级用例）。升级 OpenCode 时先查 `@opencode/client` 生成类型里的 `@deprecated ... Removed in the next minor` 提示，再实机打开设置页、触发一次首命名和任务结束命名，运行 `/auto-title` 并检查日志里没有 `[opencode-auto-title]` 降级告警。

<a name="development"></a>

## 开发

要求 Node.js >= 22。`npm run check` 等于 `npm run typecheck`（server + GUI）加 `npm test`。

```sh
npm install        # 安装开发依赖
npm run check      # 类型检查 + 单元测试
npm test           # 仅单元测试
npm run typecheck  # 仅类型检查
```

源码入口：[服务端](src/index.ts) · [服务端兼容层](src/compat.ts) · [桌面设置页](gui/init.ts) · [GUI 契约守卫](gui/compat.ts) · [终端菜单](src/tui.ts) · [RPC 契约](src/rpc.ts)。

<a name="license"></a>

## 许可证

[MIT](LICENSE)
