import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

const RPC_ID = "opencode-auto-title"
const SETTINGS_PAGE_ID = "auto-title"

type TitleMode = "local" | "custom"
type ReasoningEffort = "off" | "low" | "medium" | "high"
type SessionStatus = "auto" | "manual" | "untracked" | "untitled"

const NOTE_STYLE: UiTextProps = { size: 12, weight: "regular", lineHeight: 16, color: "text-faint", wrap: true }
const TRIGGER_TEXT: UiTextProps = {
  size: 13,
  weight: "medium",
  lineHeight: 16,
  color: "text-chrome",
  truncate: true,
  shrink: true,
  minW: 0,
}

const MODE_TEXT: Record<TitleMode, string> = {
  local: "本地 · 零额外调用",
  custom: "自定义大模型",
}

const EFFORT_OPTIONS: ReadonlyArray<{ value: ReasoningEffort; label: string }> = [
  { value: "off", label: "关闭（默认）" },
  { value: "low", label: "低 (low)" },
  { value: "medium", label: "中 (medium)" },
  { value: "high", label: "高 (high)" },
]

const ICON_CATEGORIES = [
  "💻 编码 / 修复 / 重构",
  "🏗️ 架构 / 设计 / 规划",
  "🔍 调研 / 排查 / 诊断",
  "🧪 实验 / 测试 / 验证",
  "📝 文档 / 写作 / 整理",
  "📊 报告 / 分析 / 总结",
  "📚 学习 / 教程",
  "💬 日常 / 其他",
] as const

const MODE_TRIGGER_KEY = "auto-title-mode-trigger"
const EFFORT_TRIGGER_KEY = "auto-title-effort-trigger"

interface CustomConfig {
  url: string
  apiKey: string
  model: string
  reasoningEffort: ReasoningEffort
}

interface Options {
  mode: TitleMode
  enabled: boolean
  includeChildren: boolean
  autoUpdate: boolean
  custom: CustomConfig
}

interface ConfigResponse {
  options: Options
  saved: boolean
}

interface PreviewPayload {
  mode: TitleMode
  action: "title" | "error"
  before: string
  title: string
  icon: string
  subject: string
  goal: string
  error: string
  model: string
  latencyMs: number
}

interface SessionRow {
  id: string
  title: string
  parentID: string
  status: SessionStatus
  autoTitle: string
  updatedAt: number
}

const DEFAULT_OPTIONS: Options = {
  mode: "local",
  enabled: true,
  includeChildren: true,
  autoUpdate: true,
  custom: { url: "", apiKey: "", model: "", reasoningEffort: "off" },
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizeEffort(value: unknown): ReasoningEffort {
  return value === "low" || value === "medium" || value === "high" || value === "off" ? value : "off"
}

function normalizeOptions(value: Options | undefined): Options {
  const input = value && typeof value === "object" ? value : DEFAULT_OPTIONS
  const custom = input.custom && typeof input.custom === "object" ? input.custom : DEFAULT_OPTIONS.custom
  return {
    mode: input.mode === "custom" ? "custom" : "local",
    enabled: input.enabled !== false,
    includeChildren: input.includeChildren !== false,
    autoUpdate: input.autoUpdate !== false,
    custom: {
      url: typeof custom.url === "string" ? custom.url : "",
      apiKey: typeof custom.apiKey === "string" ? custom.apiKey : "",
      model: typeof custom.model === "string" ? custom.model : "",
      reasoningEffort: normalizeEffort(custom.reasoningEffort),
    },
  }
}

function statusLabel(status: SessionStatus): string {
  if (status === "auto") return "自动标题"
  if (status === "manual") return "手动保护"
  if (status === "untitled") return "未命名"
  return "旧格式 / 未纳入"
}

function formatTime(timestamp: number): string {
  if (!timestamp) return ""
  try {
    return new Date(timestamp).toLocaleString()
  } catch {
    return ""
  }
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Toast = ctx.GetService("Toast")
  const Layout = ctx.GetService("Layout")
  const Tabs = ctx.GetService("Tabs")
  const Menu = ctx.GetService("Menu")
  const changed = ctx.CreateSignal()

  let status: "loading" | "ready" | "error" = "loading"
  let loadError = ""
  let actionError = ""
  let saving = false
  let resetting = false
  let saved = false
  let draft: Options = normalizeOptions(DEFAULT_OPTIONS)
  let savedSnapshot: Options = normalizeOptions(DEFAULT_OPTIONS)

  let sessions: SessionRow[] = []
  let sessionsLoading = false
  let sessionsError = ""
  let sessionBusy = ""

  let preview: PreviewPayload | undefined
  let previewLoading = false

  const urlEditor = ctx.CreateEditor("")
  const apiKeyEditor = ctx.CreateEditor("")
  const modelEditor = ctx.CreateEditor("")
  const previewEditor = ctx.CreateEditor("登录接口 500｜鉴权中间件排查")

  const scopeDirectory = (): string | undefined => {
    try {
      const tabs = Tabs.List()
      return tabs.find((tab) => tab.active)?.directory ?? tabs[0]?.directory
    } catch {
      return undefined
    }
  }

  const rpc = async <T,>(method: string, input: unknown) => {
    const directory = scopeDirectory()
    const res = await Server.RpcAsync<unknown>(RPC_ID, method, input, directory ? { directory } : undefined)
    const raw = res.json as unknown
    const payload =
      raw && typeof raw === "object" && "output" in raw
        ? (raw as { output: T }).output
        : (raw as T | undefined)
    return { ...res, json: payload }
  }

  const setEditor = (editor: Editor, value: string) => {
    if (editor.Text() !== value) editor.SetText(value)
  }

  const applyOptions = (value: Options | undefined) => {
    const next = normalizeOptions(value)
    draft = normalizeOptions(next)
    savedSnapshot = normalizeOptions(next)
    setEditor(urlEditor, next.custom.url)
    setEditor(apiKeyEditor, next.custom.apiKey)
    setEditor(modelEditor, next.custom.model)
  }

  const formOptions = (): Options => ({
    mode: draft.mode,
    enabled: draft.enabled,
    includeChildren: draft.includeChildren,
    autoUpdate: draft.autoUpdate,
    custom: {
      url: urlEditor.Text().trim(),
      apiKey: apiKeyEditor.Text().trim(),
      model: modelEditor.Text().trim(),
      reasoningEffort: draft.custom.reasoningEffort,
    },
  })

  const loadSessions = async () => {
    if (!Server.IsLive()) return
    sessionsLoading = true
    sessionsError = ""
    changed.Fire()
    try {
      const res = await rpc<{ sessions: SessionRow[] }>("listSessions", { limit: 10 })
      if (!res.ok || !res.json) {
        sessionsError = res.error ?? `请求失败（HTTP ${res.status}）`
      } else {
        sessions = Array.isArray(res.json.sessions) ? res.json.sessions : []
        sessionsError = ""
      }
    } catch (error) {
      sessionsError = errorText(error)
    } finally {
      sessionsLoading = false
      changed.Fire()
    }
  }

  const loadConfig = async () => {
    status = "loading"
    loadError = ""
    actionError = ""
    changed.Fire()
    if (!Server.IsLive()) {
      status = "error"
      loadError = "OpenCode 服务未连接，无法读取自动标题设置。"
      changed.Fire()
      return
    }
    try {
      const res = await rpc<ConfigResponse>("getConfig", {})
      if (!res.ok || !res.json || typeof res.json !== "object") {
        throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      }
      saved = res.json.saved === true
      applyOptions(res.json.options)
      status = "ready"
      changed.Fire()
      await loadSessions()
    } catch (error) {
      status = "error"
      loadError = errorText(error)
      changed.Fire()
    }
  }

  const save = async () => {
    if (saving || resetting || !Server.IsLive()) return
    const next = formOptions()
    if (next.mode === "custom") {
      if (!next.custom.url) {
        actionError = "自定义模式需要填写模型 URL。"
        Toast.Error("无法保存", actionError)
        changed.Fire()
        return
      }
      if (!next.custom.model) {
        actionError = "自定义模式需要填写模型 ID。"
        Toast.Error("无法保存", actionError)
        changed.Fire()
        return
      }
    }
    saving = true
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<{ options: Options }>("updateConfig", { options: next })
      if (!res.ok || !res.json || typeof res.json !== "object") {
        throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      }
      applyOptions(res.json.options)
      saved = true
      preview = undefined
      Toast.Success("设置已保存", next.mode === "custom" ? "自定义模型模式已生效。" : "本地模式已生效。")
      await loadSessions()
    } catch (error) {
      actionError = errorText(error)
      Toast.Error("保存失败", actionError)
    } finally {
      saving = false
      changed.Fire()
    }
  }

  const reset = async () => {
    if (saving || resetting || !Server.IsLive()) return
    resetting = true
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<{ options: Options }>("resetConfig", {})
      if (!res.ok || !res.json || typeof res.json !== "object") {
        throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      }
      applyOptions(res.json.options)
      saved = false
      preview = undefined
      Toast.Info("已恢复配置文件设置", "界面保存的覆盖值已移除。")
      await loadSessions()
    } catch (error) {
      actionError = errorText(error)
      Toast.Error("恢复失败", actionError)
    } finally {
      resetting = false
      changed.Fire()
    }
  }

  const runPreview = async () => {
    if (previewLoading || !Server.IsLive()) return
    const text = previewEditor.Text().trim()
    if (!text) {
      preview = {
        mode: savedSnapshot.mode,
        action: "error",
        before: "",
        title: "",
        icon: "",
        subject: "",
        goal: "",
        error: "请输入标题或消息文本，再预览效果。",
        model: "",
        latencyMs: 0,
      }
      changed.Fire()
      return
    }
    previewLoading = true
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<PreviewPayload>("previewTitle", { text })
      if (!res.ok || !res.json || typeof res.json !== "object") {
        throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      }
      preview = res.json
    } catch (error) {
      preview = {
        mode: savedSnapshot.mode,
        action: "error",
        before: text,
        title: "",
        icon: "",
        subject: "",
        goal: "",
        error: errorText(error),
        model: "",
        latencyMs: 0,
      }
    } finally {
      previewLoading = false
      changed.Fire()
    }
  }

  const renameSession = async (sessionId: string) => {
    if (sessionBusy || !Server.IsLive()) return
    sessionBusy = sessionId
    actionError = ""
    changed.Fire()
    try {
      const res = await rpc<{ action: "title" | "keep" | "error"; title: string; error: string }>("normalizeSession", {
        sessionID: sessionId,
      })
      if (!res.ok || !res.json || typeof res.json !== "object") {
        throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      }
      const payload = res.json
      if (payload.action === "error") throw new Error(payload.error || "命名失败")
      if (payload.action === "keep") Toast.Info("标题保持不变", payload.title)
      else Toast.Success("标题已更新", payload.title)
      await loadSessions()
    } catch (error) {
      actionError = errorText(error)
      Toast.Error("命名失败", actionError)
    } finally {
      sessionBusy = ""
      changed.Fire()
    }
  }

  const openModeMenu = async () => {
    if (saving || resetting || !Server.IsLive()) return
    try {
      const picked = await Menu.OpenAsync({
        anchorKey: MODE_TRIGGER_KEY,
        label: "命名方式",
        align: "end",
        minWidth: 232,
        items: [
          { id: "local", title: MODE_TEXT.local, detail: "默认", checked: draft.mode === "local" },
          { id: "custom", title: MODE_TEXT.custom, detail: "OpenAI 兼容", checked: draft.mode === "custom" },
        ],
      })
      if ((picked === "local" || picked === "custom") && picked !== draft.mode) {
        draft.mode = picked
        preview = undefined
        actionError = ""
        changed.Fire()
      }
    } catch (error) {
      actionError = errorText(error)
      changed.Fire()
    }
  }

  const openEffortMenu = async () => {
    if (saving || resetting || !Server.IsLive()) return
    try {
      const picked = await Menu.OpenAsync({
        anchorKey: EFFORT_TRIGGER_KEY,
        label: "思考强度",
        align: "end",
        minWidth: 184,
        items: EFFORT_OPTIONS.map((option) => ({
          id: option.value,
          title: option.label,
          checked: draft.custom.reasoningEffort === option.value,
        })),
      })
      const effort = EFFORT_OPTIONS.find((option) => option.value === picked)?.value
      if (effort && effort !== draft.custom.reasoningEffort) {
        draft.custom.reasoningEffort = effort
        preview = undefined
        changed.Fire()
      }
    } catch (error) {
      actionError = errorText(error)
      changed.Fire()
    }
  }

  // Native settings rows present a select as a plain value plus chevron, not the filled dialog Select control.
  const inlineSelect = (
    view: View,
    options: { key: string; label: string; value: string; disabled: boolean; onPress: () => void | Promise<void> },
  ): UiNode =>
    ui.row(
      {
        key: options.key,
        role: "button",
        label: `${options.label}：${options.value}`,
        h: 24,
        py: 4,
        pl: 8,
        pr: 4,
        gap: 4,
        radius: 4,
        align: "center",
        hover: "surface-hover",
        press: "surface-press",
        hoverTransition: "instant",
        shrink: true,
        minW: 0,
        menuTrigger: true,
        ...(options.disabled ? { opacity: 0.5 } : {}),
        onPress: view.Handler(() => {
          if (!options.disabled) return options.onPress()
        }),
      },
      [
        ui.text(options.value, TRIGGER_TEXT),
        ui.icon("select-chevron", { size: 16, color: "icon-weak" }),
      ],
    )

  const renderPreviewRows = (result: PreviewPayload): UiNode[] => {
    if (result.action === "error") {
      return [
        ui.settingsRow({
          id: "preview-error",
          title: "预览失败",
          description: result.error || "未能生成标题。",
        }),
      ]
    }
    const source =
      result.mode === "custom"
        ? `自定义模型 ${result.model || "—"} · ${result.latencyMs} ms`
        : "本地规则 · 0 次模型调用"
    return [
      ui.settingsRow({
        id: "preview-before",
        title: result.before || "（空）",
        description: "变化前",
      }),
      ui.settingsRow({
        id: "preview-after",
        title: result.title,
        description: `变化后 · ${source} · 图标 ${result.icon || "—"} · 对象 ${result.subject || "—"} · 目标 ${result.goal || "—"}`,
      }),
    ]
  }

  const buildPage = (view: View, live: boolean): UiNode => {
    if (status === "loading") {
      return ui.col({ w: "full", gap: 16 }, [
        ui.row({ gap: 8, align: "center" }, [
          ui.loader({ size: 16 }),
          ui.text("正在读取自动标题设置…", { size: 13, weight: "regular", lineHeight: 20, color: "text-muted" }),
        ]),
      ])
    }
    if (status === "error") {
      return ui.col({ w: "full", gap: 16 }, [
        ui.text(loadError || "无法读取自动标题设置。", {
          size: 13,
          weight: "regular",
          lineHeight: 20,
          color: "status-danger",
          role: "alert",
          wrap: true,
        }),
        ui.text(
          "请确认扩展中的「自动标题」已启用并允许 server-rpc；如果刚更新过插件文件，请到 设置 → 扩展 → 插件 点「重新加载」。",
          NOTE_STYLE,
        ),
        ui.row({ gap: 8 }, [
          ui.button({
            text: "重试",
            variant: "neutral",
            size: "small",
            disabled: !live,
            icon: "refresh",
            onPress: view.Handler(() => loadConfig()),
          }),
        ]),
      ])
    }

    const busy = !live || saving || resetting
    const previewRows = preview ? renderPreviewRows(preview) : []
    const sessionRows: UiNode[] = []

    if (sessionsError) {
      sessionRows.push(
        ui.settingsRow({
          id: "session-error",
          title: "最近会话读取失败",
          description: sessionsError,
        }),
      )
    } else if (sessions.length === 0) {
      sessionRows.push(
        ui.settingsRow({
          id: "session-empty",
          title: sessionsLoading ? "正在读取最近会话…" : "暂无会话",
          description: sessionsLoading ? "正在读取当前工作区的会话标题与状态。" : "当前工作区还没有可显示的会话。",
        }),
      )
    } else {
      for (const row of sessions) {
        const meta = [statusLabel(row.status)]
        if (row.parentID) meta.push("子会话")
        const when = formatTime(row.updatedAt)
        if (when) meta.push(when)
        sessionRows.push(
          ui.settingsRow(
            {
              id: `session-${row.id}`,
              title: row.title || "未命名会话",
              description: meta.join(" · "),
            },
            ui.button({
              text: savedSnapshot.mode === "custom" ? "重新命名" : "规范标题",
              variant: "neutral",
              size: "small",
              loading: sessionBusy === row.id,
              disabled: !live || Boolean(sessionBusy),
              onPress: view.Handler(() => renameSession(row.id)),
            }),
          ),
        )
      }
    }
    sessionRows.push(
      ui.settingsRow(
        {
          id: "session-refresh",
          title: "刷新列表",
          description: "读取当前工作区最近 10 个会话的标题与状态。",
        },
        ui.button({
          text: "刷新",
          variant: "neutral",
          size: "small",
          icon: "refresh",
          loading: sessionsLoading,
          disabled: !live || sessionsLoading,
          onPress: view.Handler(() => loadSessions()),
        }),
      ),
    )

    return ui.col({ w: "full", gap: 32 }, [
      !live
        ? ui.text("服务离线：当前只显示最后一次读取的内容，保存与刷新已暂停。", {
            ...NOTE_STYLE,
            color: "status-warning",
            role: "status",
          })
        : null,
      actionError
        ? ui.text(actionError, {
            size: 13,
            weight: "regular",
            lineHeight: 20,
            color: "status-danger",
            role: "alert",
            wrap: true,
          })
        : null,

      ui.settingsList({ title: "自动命名" }, [
        ui.settingsRow(
          {
            id: "mode",
            title: "命名方式",
            description:
              draft.mode === "local"
                ? "复用 OpenCode 原生标题调用并替换为更短的格式提示；不新增模型请求，也不增加费用。"
                : "用自定义 OpenAI 兼容模型生成标题，不依赖当前会话或 OpenCode 已配置的模型。",
          },
          inlineSelect(view, {
            key: MODE_TRIGGER_KEY,
            label: "命名方式",
            value: MODE_TEXT[draft.mode],
            disabled: busy,
            onPress: openModeMenu,
          }),
        ),
        ui.settingsRow(
          {
            id: "enabled",
            title: "启用自动标题",
            description: "关闭后不修改任何会话标题，已有标题保持不变。",
          },
          ui.switch({
            label: "启用自动标题",
            checked: draft.enabled,
            disabled: busy,
            onChange: view.Handler((event) => {
              draft.enabled = Boolean(event.checked)
              changed.Fire()
            }),
          }),
        ),
        ui.settingsRow(
          {
            id: "include-children",
            title: "子会话自动命名",
            description:
              draft.mode === "local"
                ? "用首条消息在本地提取标题，不调用模型。"
                : "用自定义模型为子会话生成标题；调用失败时回退到本地格式。",
          },
          ui.switch({
            label: "子会话自动命名",
            checked: draft.includeChildren,
            disabled: busy || !draft.enabled,
            onChange: view.Handler((event) => {
              draft.includeChildren = Boolean(event.checked)
              changed.Fire()
            }),
          }),
        ),
        ui.settingsRow(
          {
            id: "auto-update",
            title: "任务结束时自动更新标题",
            description:
              draft.mode === "custom"
                ? "每个任务完成（会话空闲）后，用自定义模型判断当前标题：仍贴切就保持，否则更新。每个新任务约 1 次请求；手动保护的会话不自动改。"
                : "仅自定义大模型模式生效。本地模式保持原生零额外调用，不会在任务结束时请求模型。",
          },
          ui.switch({
            label: "任务结束时自动更新标题",
            checked: draft.autoUpdate,
            disabled: busy || !draft.enabled || draft.mode !== "custom",
            onChange: view.Handler((event) => {
              draft.autoUpdate = Boolean(event.checked)
              changed.Fire()
            }),
          }),
        ),
      ]),

      draft.mode === "custom"
        ? ui.col({ w: "full", gap: 16 }, [
            ui.settingsList({ title: "自定义模型" }, [
              ui.settingsRow(
                {
                  id: "custom-url",
                  title: "模型 URL",
                  description:
                    "OpenAI 兼容接口。可填 Base URL（如 https://api.openai.com/v1）或完整 /chat/completions 地址。",
                },
                ui.field({
                  editor: urlEditor,
                  label: "模型 URL",
                  placeholder: "https://api.openai.com/v1",
                  w: 320,
                  disabled: busy,
                  clearable: true,
                }),
              ),
              ui.settingsRow(
                {
                  id: "custom-key",
                  title: "API Key",
                  description: "可选，以 Authorization: Bearer 发送；仅保存在本机插件存储。",
                },
                ui.field({
                  editor: apiKeyEditor,
                  label: "API Key",
                  placeholder: "sk-…（本地服务可留空）",
                  secure: true,
                  w: 320,
                  disabled: busy,
                  clearable: true,
                }),
              ),
              ui.settingsRow(
                {
                  id: "custom-model",
                  title: "模型 ID",
                  description: "请求体里的 model 字段，可填写该服务支持的任何模型。",
                },
                ui.field({
                  editor: modelEditor,
                  label: "模型 ID",
                  placeholder: "gpt-5.4 / deepseek-chat / …",
                  mono: true,
                  w: 320,
                  disabled: busy,
                  clearable: true,
                }),
              ),
              ui.settingsRow(
                {
                  id: "custom-effort",
                  title: "思考强度",
                  description: "作为 reasoning_effort 发送；关闭时不发送该字段。是否生效取决于模型服务。",
                },
                inlineSelect(view, {
                  key: EFFORT_TRIGGER_KEY,
                  label: "思考强度",
                  value: EFFORT_OPTIONS.find((option) => option.value === draft.custom.reasoningEffort)?.label ?? "关闭（默认）",
                  disabled: busy,
                  onPress: openEffortMenu,
                }),
              ),
            ]),
            ui.text(
              "自定义模式下，每个新会话由该模型请求 1 次生成标题；失败会回退到 OpenCode 原生标题。子会话与任务结束更新也使用该模型。",
              NOTE_STYLE,
            ),
          ])
        : null,

      ui.col({ w: "full", gap: 12 }, [
        ui.row({ gap: 8, align: "center", justify: "end", w: "full" }, [
          ui.button({
            text: saved ? "恢复配置文件值" : "重置为默认",
            variant: "neutral",
            size: "normal",
            disabled: busy,
            loading: resetting,
            onPress: view.Handler(() => reset()),
          }),
          ui.button({
            text: "保存并生效",
            variant: "primary",
            size: "normal",
            disabled: busy,
            loading: saving,
            onPress: view.Handler(() => save()),
          }),
        ]),
        ui.text(
          "保存后写入插件存储并覆盖 opencode.json 中的对应项；恢复会移除界面覆盖。预览与最近会话均使用已保存的设置。",
          NOTE_STYLE,
        ),
      ]),

      ui.settingsList({ title: "命名规则" }, [
        ui.settingsRow({
          id: "naming-format",
          title: "格式：图标 对象｜目标",
          description:
            "图标按主题选择，对象写具体主题，目标写动作或结果；使用全角 ｜ 分隔，整条标题不超过 60 个字符。",
        }),
        ui.settingsRow({
          id: "naming-icons",
          title: "图标按主题选择",
          description: ICON_CATEGORIES.join("　·　"),
        }),
      ]),

      ui.settingsList({ title: "效果预览" }, [
        ui.settingsRow(
          {
            id: "preview-input",
            title: "输入消息或旧标题",
            description: "输入一段原始消息或待规范化的标题；只做预览，不写入任何会话。",
          },
          ui.field({
            editor: previewEditor,
            label: "预览内容",
            multiline: true,
            minH: 64,
            w: 320,
            placeholder: "登录接口 500｜鉴权中间件排查",
          }),
        ),
        ui.settingsRow(
          {
            id: "preview-run",
            title: savedSnapshot.mode === "custom" ? "用自定义模型生成预览" : "用本地规则生成预览",
            description:
              savedSnapshot.mode === "custom"
                ? "使用已保存的自定义模型真实请求 1 次标题（可能产生费用），不写入会话。"
                : "使用已保存的本地规则：零模型调用、不写入会话。",
          },
          ui.button({
            text:
              previewLoading
                ? "处理中…"
                : savedSnapshot.mode === "custom"
                  ? "用自定义模型预览"
                  : "本地规范化预览",
            variant: "neutral",
            size: "small",
            icon: "speech-bubble",
            loading: previewLoading,
            disabled: previewLoading || !live,
            onPress: view.Handler(() => runPreview()),
          }),
        ),
        ...previewRows,
      ]),

      ui.col({ w: "full", gap: 16 }, [
        ui.settingsList({ title: "最近会话" }, sessionRows),
        ui.text(
          "「规范标题 / 重新命名」只作用于该会话：本地模式做本地格式化；自定义模式调用已保存的自定义模型。",
          NOTE_STYLE,
        ),
      ]),
    ])
  }

  ctx.AddCommand({
    id: "open-settings",
    title: "自动标题：打开设置与预览",
    description: "配置本地或自定义大模型自动命名，并预览「图标 对象｜目标」标题",
    keywords: "auto title 自动命名 会话标题 图标 分段 预览 自定义模型",
    slash: { name: "auto-title" },
    run: () => Layout.OpenSettings(SETTINGS_PAGE_ID),
  })

  ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: "自动标题",
    description: "默认复用 OpenCode 原生标题调用（零额外模型请求），可切换为自定义大模型；按主题选择图标并预览「图标 对象｜目标」标题。",
    icon: "speech-bubble",
    render: (view) => {
      const live = Server.IsLive()
      return view.Memo("auto-title-settings", `${changed.Version()}:${live}`, () => buildPage(view, live))
    },
  })

  Server.Connected.Connect((online) => {
    if (!online) {
      changed.Fire()
      return
    }
    if (status === "error") void loadConfig()
    else if (status === "ready") void loadSessions()
  })

  task.spawn(async () => {
    await loadConfig()
  })
})
