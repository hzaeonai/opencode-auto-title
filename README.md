<!-- stack-readme:masthead -->
<div align="center">

<h1>opencode-auto-title</h1>

<p><strong>OpenCode V2 自动标题插件：默认复用原生 title 调用，可切换自定义 OpenAI 兼容模型；统一生成「图标 对象｜目标」标题，桌面与终端共用设置。</strong></p>

<p><a href="#quick-start"><strong>快速开始</strong></a> &nbsp;·&nbsp; <a href="src/index.ts"><strong>服务端入口</strong></a></p>

<!-- stack-readme:metadata -->
<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-eab308?style=flat-square" alt="许可证 · MIT"></a>
  <img src="https://img.shields.io/badge/OpenCode-V2.6.7-3776ab?style=flat-square" alt="OpenCode V2.6.7">
  <img src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-0.9.3-16a34a?style=flat-square" alt="版本 · 0.9.3">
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

## 使用示例

会话标题统一为 `图标 对象｜目标`，例如 `🔍 登录接口 500｜鉴权中间件排查`；后台自动流程只改自动标题，手动标题不会被覆盖。插件支持两种模式：

| 模式 | 行为 | 模型调用与成本 |
| --- | --- | --- |
| 本地（默认） | 复用 OpenCode 原生 `title` 调用并替换为更短格式提示；子会话用首条消息本地提取标题 | 不新增模型请求；标题系统提示约 1,776 字符（OpenCode 2.6.7 内置约 1,806 字符） |
| 自定义大模型 | 用 OpenAI 兼容 `/chat/completions` 生成首轮、子会话、预览与重新命名标题；失败回退原生标题 | 每个新会话、预览、重新命名或任务结束评估各 1 次请求，由自定义服务计费 |

自定义模式可独立配置模型 URL、API Key（可选）、模型 ID、推理强度（原生下拉：关闭 / 低 / 中 / 高，对应省略或发送 `reasoning_effort`），不使用当前会话或 OpenCode 已配置的模型。自定义调用会在本机累计调用次数与 Token 估算，在设置页「模型消耗」按时间区间展示。

标题统一为「图标 对象｜目标」，图标按主题选择；本地模式与自定义大模型共用同一套格式和分类：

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

本地规则在缺少图标或遇到旧式纯标题时，会按对象与目标中的关键词归入相应图标；自定义模式沿用同一套提示词与本地解析兜底。标题最长 30 个字符（建议 14–22）；对象写具体主题（2–6 个汉字或 1–2 个英文词），目标写要完成的动作或结果（2–6 个汉字或 1–3 个英文词），两段不重复、只保留一个主任务。原始报错、异常名、日志、路径和蛇形标识会先概括成自然主题，不直接照抄；例如 `🧪 Sourcewright 真机复验｜逐项实证验收` 收紧为 `🧪 Sourcewright｜真机复验`，`websocket_connection_limit_reached response timeout` 改写为 `🔍 WebSocket 超时｜Key 探测排查`。桌面设置页的「最近决策」保留最近 200 次已改/未改记录，包含前后标题、原因、时间与会话标识，每页 5 条并支持翻页。

使用边界：

- OpenCode 会话标题是单个字符串，图标用 emoji、分段用全角 `｜`；受宿主限制无法渲染独立矢量图标组件。
- 本地模式零新增模型调用，因此不做语义级自动话题更新；需要自动更新时切到自定义模式（任务结束评估）或手动重新命名。
- 自定义模型仅支持 OpenAI 兼容 `/chat/completions`；费用由自定义模型服务计费。桌面端把 API Key 存入系统钥匙串（macOS Keychain / Windows Credential Manager / Linux Secret Service），不写入插件存储或日志；服务端只在内存中持有。OpenCode 热重载服务端而桌面端仍在运行时，桌面端只在 `Server.Connected` 重连上线，或读取配置发现服务端缺 Key 且 GUI 仍缓存钥匙串 Key 时按需同步一次（不再每秒轮询盲发）；若后台请求在同步前已因缺少 Key 收到 401，会短暂等待 Key 恢复后重试一次，减少热重载造成的误失败。API Key 上限为 2560 UTF-8 字节（服务端 `Buffer.byteLength`、GUI 纯 JS 计字节）。系统钥匙串不可用或纯 TUI 时，可通过环境变量 `OPENCODE_AUTO_TITLE_API_KEY` 提供。带 Key 的请求远端仅允许 HTTPS，HTTP 仅允许本机回环地址，并拒绝重定向。
- 外部调度器（如 Antigravity 的 OpenCode runner）创建会话时预置的任务名记为临时标题而非人工改名；自定义模式任务结束时同样评估更新。之后人工改过的标题仍受保护，不会自动覆盖。
- 模型消耗统计只统计插件发起的自定义模型请求，不包含本地零调用复用或 OpenCode 自身其它调用；自定义响应有 `usage` 时记录实际 token，否则标注估算；只保存每日聚合数字，不保存草稿、密钥或逐条请求内容。
- 已在 OpenCode 2.6.7 上验证服务端、TUI 与 GUI 类型检查及 32 项单元测试；GUI 与 hook 属 OpenCode V2 实验接口，升级后需复验。

<a name="quick-start"></a>

## 快速开始

### 让 Agent 安装

```text
请把当前仓库安装为 OpenCode V2 插件并启用：
1. 复制到 ~/.config/opencode/plugins/opencode-auto-title（排除 node_modules、tests、.git），保留 package.json、src/、gui/；无需修改 opencode.json。
2. 提醒我到 设置 → 扩展 → 插件 启用「自动标题」并允许 server-rpc。
3. 打开 设置 → 会话自动命名，或在输入框运行 /auto-title。
```

### 手动安装

1. 在仓库根目录同步安装副本。OpenCode 自动发现该目录，无需改 `opencode.json`：

```sh
DEST="$HOME/.config/opencode/plugins/opencode-auto-title"
mkdir -p "$DEST"
rsync -a --delete --exclude node_modules --exclude tests --exclude .git ./ "$DEST/"
```

2. 桌面端打开 **设置 → 扩展 → 插件**，找到「自动标题」并启用或点「重新加载」。首次启用会按文件 SHA-256 请求信任，唯一能力是 `server-rpc`；修改插件文件后需重新确认。
3. 打开 **设置 → 会话自动命名**，或在输入框运行 `/auto-title`；终端 TUI 同样输入 `/auto-title`。

### 第一次验证

新建会话并发送第一条消息，标题应变成 `图标 对象｜目标`（例如 `🔍 登录接口 500｜鉴权中间件排查`）。已有标题不会在本地模式被自动改写；需要手动整理旧会话时，使用 TUI `/auto-title` →「重新命名某个会话…」；自定义模式下该操作调用已保存的自定义模型。

### 模式与配置

- `mode: "local"`（默认）零额外调用；切到 `custom` 时填写模型 URL、API Key（可选）、模型 ID、推理强度并点「保存」。普通设置在插件存储 `settings:v2`（不含 API Key），保存后覆盖 `opencode.json` 同名项；「恢复默认」移除配置覆盖并删除系统钥匙串中的 API Key。
- 自定义模式可开启「任务结束时更新标题」（`autoUpdate`，默认开）：每个新任务完成调用 1 次自定义模型，回 `KEEP` 保持或更新标题；过长、重复或照抄报错串的标题也会被收紧为更短更清楚的标题；同一任务不重复调用，手动保护会话不自动改。本地模式不做语义级自动更新。Antigravity 等外部派发器预置的任务名按临时标题处理，任务结束时也会评估更新。
- 模型 URL 填完整 `/chat/completions` 或 Base URL（如 `https://api.openai.com/v1`）；未写协议时远端默认 HTTPS、回环地址默认 HTTP。API Key 不写插件存储、不写日志，自定义请求超时 20 秒，失败自动回退 OpenCode 原生标题。
- 设置页包含「模型消耗」卡片：按「今日 / 近 7 天 / 近 30 天 / 全部」查看自定义模型调用次数、成功/失败与输入/输出/总 Token；无 provider `usage` 时按字符估算并标注「含估算」。
- 桌面设置页底部可展开「标题预览」与「最近决策」；预览使用已保存设置，本地模式为零调用本地格式化，自定义模式调用自定义模型。
- 手动改过的标题不会被后台自动改写；清空标题或回退为 `New session - …` / `Child session - …` 后重新接管。

**你会得到** · 新会话标题带图标与全角 ｜ 分段；自定义模式下任务结束可自动更新标题，手动标题不被后台覆盖。

## 亮点

- 本地模式（默认）：复用 OpenCode 原生 title 调用并替换为更短格式提示，零新增模型请求，不轮询、无后台任务。
- 自定义大模型模式：OpenAI 兼容 URL / 模型 ID / 推理强度；API Key 由桌面端存入系统钥匙串，不写入插件存储或日志；调用次数与 Token 估算按日聚合展示。
- 标题统一为「图标 对象｜目标」并追求一眼看懂：总长不超过 30 字符，建议 14–22；两段不重复、不照抄原始报错串，缺图标或旧式纯标题由本地解析器补齐。
- 任务结束自动更新：自定义模式下每个新任务完成调用 1 次评估，返回 KEEP 保持或更新；过长的标题会收紧，手动保护标题不覆盖。Antigravity 等外部派发器预置的任务名按临时标题处理，任务结束照常评估改名。
- 桌面与终端统一：桌面原生设置页（设置 → 会话自动命名）与 TUI /auto-title 菜单共用存储、RPC 和规则。
- 最近决策：桌面设置页可展开「最近决策」，查看最近 200 次已改/未改、前后标题、触发原因与时间，每页 5 条。

## 常用命令

**1. 安装开发依赖**

```sh
npm install
```

**2. 运行类型检查与单元测试**

```sh
npm run check
```

**3. 仅运行单元测试**

```sh
npm test
```

## 使用指南

[服务端入口](src/index.ts) · [桌面设置页](gui/init.ts) · [终端菜单](src/tui.ts) · [RPC 契约](src/rpc.ts)

<a name="license"></a>

## 许可证

[MIT](LICENSE)
