<!-- stack-readme:masthead -->
<div align="center">

<h1>opencode-auto-title</h1>

<p><strong>OpenCode V2 自动标题插件：默认复用原生 title 调用、不新增模型请求，也可切换自定义 OpenAI 兼容模型；桌面与终端统一把会话命名为「图标 对象｜目标」。</strong></p>

<p><a href="#quick-start"><strong>快速开始</strong></a> &nbsp;·&nbsp; <a href="src/index.ts"><strong>服务端入口</strong></a></p>

<!-- stack-readme:metadata -->
<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-eab308?style=flat-square" alt="许可证 · MIT"></a>
  <img src="https://img.shields.io/badge/OpenCode-V2.6.7-3776ab?style=flat-square" alt="OpenCode V2.6.7">
  <img src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-0.9.4-16a34a?style=flat-square" alt="版本 · 0.9.4">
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

| 模式 | 标题如何生成 | 模型调用与成本 |
| --- | --- | --- |
| **本地（默认）** | 复用 OpenCode 原生 `title` 调用，只把系统提示替换为更短的分段格式；子会话从首条消息本地提取标题。 | 不新增模型请求；不轮询、无后台任务。 |
| **自定义大模型** | 调用你配置的 OpenAI 兼容 `/chat/completions`；失败自动回退原生标题。 | 首轮、子会话、预览、重新命名各 1 次请求；开启任务结束更新后，每个新任务完成再评估 1 次，由自定义服务计费。 |

- **自定义配置**：在设置页填写模型 URL（完整 `/chat/completions` 或 Base URL，如 `https://api.openai.com/v1`）、API Key（可选）、模型 ID 和推理强度（原生下拉：关闭 / 低 / 中 / 高；关闭省略，其余发送对应的 `reasoning_effort`）。它独立于当前会话模型；未写协议时远端默认 HTTPS、回环地址默认 HTTP。
- **任务结束时更新标题**（自定义模式，`autoUpdate` 默认开）：每个新任务完成调用 1 次，模型回 `KEEP` 保持原标题，否则更新；过长、重复或照抄报错串的标题会被收紧，同一任务不重复调用。本地模式不做语义级自动更新。
- **手动标题受保护**：后台自动流程只改自动标题，手动改过的标题不会被覆盖；清空标题或回退为 `New session - …` / `Child session - …` 后重新接管。Antigravity 等外部派发器创建会话时预置的任务名算临时标题，不是人工改名，自定义模式任务结束照常评估。
- **设置页其他入口**：「标题预览」用已保存设置检查效果（本地零调用格式化，自定义调用 1 次模型）；「最近决策」保留最近 200 次已改 / 未改 / 失败记录，含前后标题、触发原因、时间与会话标识，每页 5 条；「模型消耗」按今日 / 近 7 天 / 近 30 天 / 全部查看；「恢复默认」移除配置覆盖并清除系统钥匙串中的 API Key。

两种模式共用同一套格式：**`图标 对象｜目标`**（全角 `｜`）。总长不超过 30 字符，建议 14–22；对象写具体主题（2–6 个汉字或 1–2 个英文词），目标写要完成的动作或结果（2–6 个汉字或 1–3 个英文词），两段不重复、只保留一个主任务。原始报错、异常名、日志、路径和蛇形标识会先概括成自然主题，不直接照抄。本地的零调用规范化不会给原生标题硬套「要点梳理」：会优先把产品/语言前缀作对象、其余任务作目标；中文标题按「与 / 和」或句尾动作词拆段；长蛇形错误标识转成可读的短主题。例如 `sw-license offline issuance CLI` → `💻 sw-license｜Offline Issuance`，`Rust 授权接入与 Word 试用水印截断` → `💻 Rust 授权接入｜Word 试用水印截断`。自定义模式沿用同一套格式要求与本地解析兜底。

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
1. 将仓库软链到 ~/.config/opencode/plugins/opencode-auto-title（先备份同名旧项，无需修改 opencode.json）。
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

新建会话并发送第一条消息，标题应变成 `图标 对象｜目标`（例如 `🔍 登录接口 500｜鉴权中间件排查`）。本地模式不会在任务结束时做语义级自动更新，但会修正仍由插件管理的旧版不良规范化标题；手动标题不受影响。需要手动整理任意旧会话时，在 TUI 输入 `/auto-title` →「重新命名会话…」，自定义模式下该操作会优先调用已保存的自定义模型。

**你会得到** · 新会话标题统一为「图标 对象｜目标」；自定义模式下任务结束可自动更新标题，手动标题不被后台覆盖。

## 亮点

- 本地模式（默认）复用 OpenCode 原生 title 调用，不新增模型请求、不轮询、无后台任务。
- 自定义大模型模式支持 OpenAI 兼容 /chat/completions、模型 URL / ID / 推理强度与可选 API Key，失败回退原生标题。
- 标题统一为「图标 对象｜目标」，总长不超过 30 字符，按 8 类主题选择图标。
- 本地纠偏：原生标题缺少图标或分段时，不用额外模型调用即可按产品前缀、连接词或动作后缀重排；旧版误规范化的自动标题在重新加载后自动修正。
- 手动标题受保护；外部派发器预置的任务名按临时标题处理。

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

**4. 仅运行类型检查**

```sh
npm run typecheck
```

## 使用指南

[服务端入口](src/index.ts) · [桌面设置页](gui/init.ts) · [终端菜单](src/tui.ts) · [RPC 契约](src/rpc.ts)

<a name="license"></a>

## 许可证

[MIT](LICENSE)
