import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { canResyncKey, shouldSyncAfterRead, shouldUploadKeychainSecret } from "./key-sync"
import { resolveWindowContract } from "./compat"
import { utf8ByteLength } from "./utf8"

const RPC_ID = "opencode-auto-title"
const SETTINGS_PAGE_ID = "auto-title"

type TitleMode = "local" | "custom"
type ReasoningEffort = "off" | "low" | "medium" | "high"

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
  local: "本地",
  custom: "自定义",
}

const EFFORT_OPTIONS: ReadonlyArray<{ value: ReasoningEffort; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
]

const MODE_TRIGGER_KEY = "auto-title-mode-trigger"
const EFFORT_TRIGGER_KEY = "auto-title-effort-trigger"
const DECISION_PAGE_SIZE = 5
const API_KEY_SECRET = "custom_model_api_key"
const API_KEY_MAX_LENGTH = 2560
const USAGE_RANGE_KEY = "auto-title-usage-range"
type UsageRange = "today" | "last7" | "last30" | "all"
const USAGE_RANGES: UsageRange[] = ["today", "last7", "last30", "all"]
const USAGE_LABELS: Record<UsageRange, string> = { today: "今日", last7: "近 7 天", last30: "近 30 天", all: "全部" }

interface UsageSummary {
  range: UsageRange
  requests: number
  successes: number
  failures: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  estimatedRequests: number
  estimated: boolean
}

interface CustomConfig {
  url: string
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
  apiKeySet: boolean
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

type DecisionAction = "renamed" | "kept" | "failed"

interface DecisionRow {
  id: string
  time: number
  sessionID: string
  previousTitle: string
  title: string
  action: DecisionAction
  mode: TitleMode
  model: string
  reason: string
}

const DEFAULT_OPTIONS: Options = {
  mode: "local",
  enabled: true,
  includeChildren: true,
  autoUpdate: true,
  custom: { url: "", model: "", reasoningEffort: "off" },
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
      model: typeof custom.model === "string" ? custom.model : "",
      reasoningEffort: normalizeEffort(custom.reasoningEffort),
    },
  }
}

function formatCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString("en-US")
}

function emptyUsage(range: UsageRange): UsageSummary {
  return { range, requests: 0, successes: 0, failures: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedRequests: 0, estimated: false }
}

function padTime(value: number): string {
  return String(value).padStart(2, "0")
}

function formatTime(timestamp: number): string {
  if (!timestamp) return ""
  try {
    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime())) return ""
    const offset = -date.getTimezoneOffset()
    const sign = offset >= 0 ? "+" : "-"
    const absolute = Math.abs(offset)
    const zone = `UTC${sign}${padTime(Math.floor(absolute / 60))}:${padTime(absolute % 60)}`
    return `${date.getFullYear()}-${padTime(date.getMonth() + 1)}-${padTime(date.getDate())} ${padTime(date.getHours())}:${padTime(date.getMinutes())}:${padTime(date.getSeconds())} ${zone}`
  } catch {
    return ""
  }
}

// Every host primitive and service method this window touches. The Desktop GUI API is
// experimental; checking it up front turns a host rename into a disabled desktop surface
// (server-side titles and RPC keep working) instead of a thrown window setup.
const WINDOW_CONTRACT = {
  primitives: ["GetService", "CreateSignal", "CreateEditor", "AddCommand", "AddSettingsPage"],
  services: {
    Server: ["IsLive", "RpcAsync", "Connected.Connect"],
    Toast: ["Error", "Info", "Success"],
    Layout: ["OpenSettings"],
    Tabs: ["List"],
    Menu: ["OpenAsync"],
    Secrets: ["Available", "GetAsync", "SetAsync", "DeleteAsync"],
  },
}

export default plugin.defineWindow((ctx) => {
  const contract = resolveWindowContract(ctx, WINDOW_CONTRACT)
  if (!contract.ok) {
    console.error("[opencode-auto-title] Desktop host contract mismatch; settings UI disabled:", contract.missing.join(", "))
    return
  }
  const Server = ctx.GetService("Server")
  const Toast = ctx.GetService("Toast")
  const Layout = ctx.GetService("Layout")
  const Tabs = ctx.GetService("Tabs")
  const Menu = ctx.GetService("Menu")
  const Secrets = ctx.GetService("Secrets")
  const changed = ctx.CreateSignal()

  let status: "loading" | "ready" | "error" = "loading"
  let loadError = ""
  let actionError = ""
  let saving = false
  let resetting = false
  let saved = false
  let draft: Options = normalizeOptions(DEFAULT_OPTIONS)
  let savedSnapshot: Options = normalizeOptions(DEFAULT_OPTIONS)

  let decisions: DecisionRow[] = []
  let decisionTotal = 0
  let decisionPage = 0
  let decisionsLoading = false
  let decisionsError = ""
  let previewOpen = false
  let decisionsOpen = false
  let apiKeySet = false
  let keychainAvailable = false
  let keychainKeySet = false
  let cachedApiKey = ""
  let apiKeyRevision = 0

  let preview: PreviewPayload | undefined
  let previewLoading = false
  let usageRange: UsageRange = "today"
  let usageSummary: UsageSummary = emptyUsage("today")
  let usageLoading = false
  let usageError = ""
  let usageSequence = 0
  let usageFetchedAt = 0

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
    setEditor(modelEditor, next.custom.model)
  }

  const formOptions = (): Options => ({
    mode: draft.mode,
    enabled: draft.enabled,
    includeChildren: draft.includeChildren,
    autoUpdate: draft.autoUpdate,
    custom: {
      url: urlEditor.Text().trim(),
      model: modelEditor.Text().trim(),
      reasoningEffort: draft.custom.reasoningEffort,
    },
  })

  const syncKeychainKey = async () => {
    let available = false
    try {
      available = Boolean(Secrets.Available())
    } catch {
      available = false
    }
    keychainAvailable = available
    if (!available) {
      keychainKeySet = false
      cachedApiKey = ""
      changed.Fire()
      return
    }
    try {
      const secret = await Secrets.GetAsync(API_KEY_SECRET)
      const key = typeof secret === "string" ? secret.trim() : ""
      if (!key) {
        keychainKeySet = false
        cachedApiKey = ""
        changed.Fire()
        return
      }
      // The same cached key was already applied by reconnect/on-demand sync or a previous read.
      // Reading settings must not blindly resend credentials on every refresh.
      if (!shouldUploadKeychainSecret(keychainKeySet, cachedApiKey, key)) {
        changed.Fire()
        return
      }
      cachedApiKey = key
      apiKeyRevision += 1
      const res = await rpc<{ apiKeySet: boolean }>("setApiKey", { apiKey: key })
      if (cachedApiKey !== key) return
      if (!res.ok || !res.json) {
        keychainKeySet = true
        actionError = res.error ?? "系统钥匙串中的 API Key 未能同步到服务端。"
        changed.Fire()
        return
      }
      keychainKeySet = true
      apiKeySet = res.json.apiKeySet === true
    } catch {
      keychainKeySet = false
      cachedApiKey = ""
      actionError = "无法读取系统钥匙串中的 API Key。"
    } finally {
      changed.Fire()
    }
  }

  // OpenCode hot reload can replace the server VM while this GUI VM stays alive. Its memory-only
  // key is then empty; replay the cached keychain value only on reconnect or an on-demand read.
  let resyncInFlight: { key: string; revision: number; promise: Promise<void> } | undefined
  const resyncKey = (): Promise<void> => {
    const key = cachedApiKey
    if (!canResyncKey(keychainKeySet, key, Server.IsLive())) return Promise.resolve()
    const revision = apiKeyRevision
    if (resyncInFlight && resyncInFlight.key === key && resyncInFlight.revision === revision) {
      return resyncInFlight.promise
    }
    // Reconnect and an on-demand read may race; coalesce the same key/revision to one RPC.
    const entry = { key, revision, promise: Promise.resolve() }
    resyncInFlight = entry
    entry.promise = (async () => {
      try {
        const res = await rpc<{ apiKeySet: boolean }>("setApiKey", { apiKey: key })
        if (revision !== apiKeyRevision || cachedApiKey !== key) return
        if (res.ok && res.json?.apiKeySet && !apiKeySet) {
          apiKeySet = true
          changed.Fire()
        }
      } catch {
        // The next reconnect or on-demand read retries; there is no background heartbeat.
      } finally {
        if (resyncInFlight === entry) resyncInFlight = undefined
      }
    })()
    return entry.promise
  }

  const loadDecisions = async (page: number = decisionPage) => {
    if (!Server.IsLive() || decisionsLoading) return
    let target = Math.max(0, Math.floor(page))
    if (decisionTotal > 0) {
      target = Math.min(target, Math.max(0, Math.ceil(decisionTotal / DECISION_PAGE_SIZE) - 1))
    }
    decisionsLoading = true
    decisionsError = ""
    changed.Fire()
    try {
      const res = await rpc<{ decisions: DecisionRow[]; total: number; offset: number; hasMore: boolean }>("listDecisions", {
        limit: DECISION_PAGE_SIZE,
        offset: target * DECISION_PAGE_SIZE,
      })
      if (!res.ok || !res.json) {
        decisionsError = res.error ?? `请求失败（HTTP ${res.status}）`
      } else {
        const total = typeof res.json.total === "number" && res.json.total >= 0 ? Math.floor(res.json.total) : 0
        const lastPage = Math.max(0, Math.ceil(total / DECISION_PAGE_SIZE) - 1)
        if (total === 0 || target <= lastPage) {
          decisions = Array.isArray(res.json.decisions) ? res.json.decisions : []
          decisionTotal = total
          decisionPage = target
          decisionsError = ""
        } else {
          decisions = []
          decisionTotal = total
          decisionPage = lastPage
          decisionsError = ""
        }
      }
    } catch (error) {
      decisionsError = errorText(error)
    } finally {
      decisionsLoading = false
      changed.Fire()
    }
  }

  const loadUsage = async (range: UsageRange = usageRange) => {
    const sequence = ++usageSequence
    usageRange = range
    usageLoading = true
    usageError = ""
    usageFetchedAt = Date.now()
    changed.Fire()
    if (!Server.IsLive()) {
      if (sequence === usageSequence) {
        usageLoading = false
        usageSummary = emptyUsage(range)
        usageError = "服务未连接"
        changed.Fire()
      }
      return
    }
    try {
      const res = await rpc<UsageSummary>("getUsage", { range })
      if (sequence !== usageSequence) return
      if (!res.ok || !res.json) throw new Error(res.error ?? `RPC 请求失败（HTTP ${res.status}）`)
      const n = (value: unknown): number =>
        typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
      const raw = res.json
      usageSummary = {
        range,
        requests: n(raw.requests),
        successes: n(raw.successes),
        failures: n(raw.failures),
        inputTokens: n(raw.inputTokens),
        outputTokens: n(raw.outputTokens),
        totalTokens: n(raw.totalTokens),
        estimatedRequests: n(raw.estimatedRequests),
        estimated: raw.estimated === true,
      }
    } catch (error) {
      if (sequence === usageSequence) {
        usageError = errorText(error)
        usageSummary = emptyUsage(range)
      }
    } finally {
      if (sequence === usageSequence) {
        usageLoading = false
        changed.Fire()
      }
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
      const serverKeySet = res.json.apiKeySet === true
      apiKeySet = serverKeySet
      applyOptions(res.json.options)
      // On-demand: a hot-reloaded server reports no key while this GUI still holds the keychain cache.
      if (shouldSyncAfterRead(serverKeySet, keychainKeySet, cachedApiKey)) await resyncKey()
      await syncKeychainKey()
      status = "ready"
      changed.Fire()
      await loadDecisions()
      await loadUsage(usageRange)
    } catch (error) {
      status = "error"
      loadError = errorText(error)
      changed.Fire()
    }
  }

  const save = async () => {
    if (saving || resetting || !Server.IsLive()) return
    const next = formOptions()
    const typedKey = apiKeyEditor.Text().trim()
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
    if (typedKey) {
      if (!keychainAvailable) {
        actionError = "系统钥匙串不可用；请使用环境变量 OPENCODE_AUTO_TITLE_API_KEY。"
        Toast.Error("无法保存 API Key", actionError)
        changed.Fire()
        return
      }
      if (utf8ByteLength(typedKey) > API_KEY_MAX_LENGTH || /[\r\n\x00]/.test(typedKey)) {
        actionError = "API Key 格式无效。"
        Toast.Error("无法保存 API Key", actionError)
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
      let savedKey = false
      if (typedKey) {
        try {
          const stored = await Secrets.SetAsync(API_KEY_SECRET, typedKey)
          if (!stored) throw new Error("无法写入系统钥匙串。")
          const keyRes = await rpc<{ apiKeySet: boolean }>("setApiKey", { apiKey: typedKey })
          if (!keyRes.ok || !keyRes.json) {
            throw new Error(keyRes.error ?? "API Key 未能应用到服务端。")
          }
          keychainKeySet = true
          cachedApiKey = typedKey
          apiKeyRevision += 1
          apiKeySet = keyRes.json.apiKeySet === true
          apiKeyEditor.SetText("")
          savedKey = true
        } catch (error) {
          actionError = `设置已保存，但 API Key 未保存：${errorText(error)}`
          Toast.Error("API Key 保存失败", actionError)
          await loadDecisions()
          return
        }
      }
      Toast.Success(
        "设置已保存",
        savedKey ? "API Key 已存入系统钥匙串。" : next.mode === "custom" ? "自定义模型模式已生效。" : "本地模式已生效。",
      )
      await loadDecisions()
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
    cachedApiKey = ""
    apiKeyRevision += 1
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
      let cleanupError = ""
      try {
        const keyRes = await rpc<{ apiKeySet: boolean }>("setApiKey", { apiKey: "" })
        if (!keyRes.ok || !keyRes.json) cleanupError = keyRes.error ?? "无法清除服务端 API Key。"
        else apiKeySet = keyRes.json.apiKeySet === true
      } catch (error) {
        cleanupError = errorText(error)
      }
      const hadStoredKey = keychainKeySet
      try {
        if (keychainAvailable) {
          const deleted = await Secrets.DeleteAsync(API_KEY_SECRET)
          if (hadStoredKey && !deleted) cleanupError ||= "无法从系统钥匙串删除 API Key。"
        } else if (hadStoredKey) {
          cleanupError ||= "系统钥匙串不可用。"
        }
      } catch (error) {
        cleanupError ||= errorText(error)
      }
      keychainKeySet = false
      apiKeyEditor.SetText("")
      if (cleanupError) {
        actionError = `设置已恢复，但 API Key 清理失败：${cleanupError}`
        Toast.Error("API Key 清理失败", actionError)
      } else {
        Toast.Info("已恢复默认设置", "配置覆盖与已保存的 API Key 已移除。")
      }
      await loadDecisions()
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

  const openModeMenu = async () => {
    if (saving || resetting || !Server.IsLive()) return
    try {
      const picked = await Menu.OpenAsync({
        anchorKey: MODE_TRIGGER_KEY,
        label: "命名方式",
        align: "end",
        minWidth: 160,
        items: [
          { id: "local", title: MODE_TEXT.local, checked: draft.mode === "local" },
          { id: "custom", title: MODE_TEXT.custom, checked: draft.mode === "custom" },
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
        label: "推理强度",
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

  const openUsageRangeMenu = async (busy: boolean) => {
    if (busy) return
    try {
      const picked = await Menu.OpenAsync({
        anchorKey: USAGE_RANGE_KEY,
        label: "统计区间",
        align: "end",
        minWidth: 152,
        items: USAGE_RANGES.map((range) => ({ id: range, title: USAGE_LABELS[range], checked: usageRange === range })),
      })
      const next = USAGE_RANGES.find((range) => range === picked)
      if (next) await loadUsage(next)
    } catch (error) {
      usageError = errorText(error)
      changed.Fire()
    }
  }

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
        description: `变化后 · ${source}`,
      }),
    ]
  }

  const buildPage = (view: View, live: boolean): UiNode => {
    if (status === "loading") {
      return ui.col({ w: "full", gap: 16 }, [
        ui.row({ gap: 8, align: "center" }, [
          ui.loader({ size: 16 }),
          ui.text("正在读取设置…", { size: 13, weight: "regular", lineHeight: 20, color: "text-muted" }),
        ]),
      ])
    }
    if (status === "error") {
      return ui.col({ w: "full", gap: 16 }, [
        ui.text(loadError || "无法读取设置。", {
          size: 13,
          weight: "regular",
          lineHeight: 20,
          color: "status-danger",
          role: "alert",
          wrap: true,
        }),
        ui.text("请确认插件已启用并允许 server-rpc。", NOTE_STYLE),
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
    const usage = usageSummary
    const usageDescription = usageError
      ? `读取失败：${usageError}`
      : `输入 ${formatCount(usage.inputTokens)} · 输出 ${formatCount(usage.outputTokens)}${usage.estimated ? " · 含估算" : ""}`
    const previewRows = preview ? renderPreviewRows(preview) : []
    const decisionRows: UiNode[] = []
    if (decisionsError) {
      decisionRows.push(
        ui.settingsRow({
          id: "decisions-error",
          title: "最近决策读取失败",
          description: decisionsError,
        }),
      )
    } else if (decisions.length === 0) {
      decisionRows.push(
        ui.settingsRow({
          id: "decisions-empty",
          title: decisionsLoading ? "正在读取决策…" : "暂无决策记录",
          description: decisionsLoading ? "正在读取最近记录。" : "自动命名或任务结束评估后会出现在这里。",
        }),
      )
    } else {
      for (const decision of decisions) {
        const changed = decision.action === "renamed"
        const failed = decision.action === "failed"
        const title = changed
          ? `${decision.previousTitle || "未命名"} → ${decision.title || "未命名"}`
          : decision.title || decision.previousTitle || "未命名"
        const meta = [decision.reason]
        const when = formatTime(decision.time)
        if (when) meta.push(when)
        if (decision.sessionID) meta.push(`#${decision.sessionID.slice(-6)}`)
        decisionRows.push(
          ui.settingsRow(
            {
              id: `decision-${decision.id}`,
              title,
              description: meta.filter(Boolean).join(" · "),
            },
            ui.badge({
              text: changed ? "已改" : failed ? "失败" : "未改",
              variant: changed ? "success" : failed ? "warning" : "accent",
            }),
          ),
        )
      }
    }
    if (!decisionsError && decisions.length > 0 && decisionTotal > DECISION_PAGE_SIZE) {
      const totalPages = Math.max(1, Math.ceil(decisionTotal / DECISION_PAGE_SIZE))
      const page = Math.min(decisionPage, totalPages - 1)
      const start = page * DECISION_PAGE_SIZE + 1
      const end = Math.min(decisionTotal, (page + 1) * DECISION_PAGE_SIZE)
      decisionRows.push(
        ui.settingsRow(
          {
            id: "decisions-pager",
            title: `第 ${page + 1} / ${totalPages} 页`,
            description: `第 ${start}–${end} 条，共 ${decisionTotal} 条`,
          },
          ui.row({ gap: 8, align: "center" }, [
            ui.button({
              key: "decisions-prev",
              text: "上一页",
              variant: "neutral",
              size: "small",
              disabled: decisionsLoading || page <= 0,
              onPress: view.Handler(() => loadDecisions(page - 1)),
            }),
            ui.button({
              key: "decisions-next",
              text: "下一页",
              variant: "neutral",
              size: "small",
              disabled: decisionsLoading || page >= totalPages - 1,
              onPress: view.Handler(() => loadDecisions(page + 1)),
            }),
            ui.button({
              key: "decisions-refresh",
              text: "刷新",
              variant: "neutral",
              size: "small",
              icon: "refresh",
              loading: decisionsLoading,
              disabled: decisionsLoading,
              onPress: view.Handler(() => loadDecisions(decisionPage)),
            }),
          ]),
        ),
      )
    }

    const settingsPanel = ui.col({ w: "full", gap: 16 }, [
      ui.settingsList({}, [
        ui.settingsRow(
          {
            id: "mode",
            title: "命名方式",
            description:
              draft.mode === "local"
                ? "复用原生标题调用，不新增模型请求或费用。"
                : "用自定义 OpenAI 兼容模型生成标题，独立于 OpenCode 当前模型。",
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
            description: "新会话自动生成标题。",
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
            description: "子会话也自动生成标题。",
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
            title: "任务结束时更新标题",
            description: "仅自定义模式，任务完成后按需更新。",
          },
          ui.switch({
            label: "任务结束时更新标题",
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
        ? ui.settingsList({ title: "自定义模型" }, [
              ui.settingsRow(
                {
                  id: "custom-url",
                  title: "模型 URL",
                  description: "OpenAI 兼容的 Base URL 或完整接口地址。",
                },
                ui.field({
                  editor: urlEditor,
                  label: "模型 URL",
                  placeholder: "https://api.openai.com/v1",
                  w: 320,
                  disabled: busy,
                  clearable: urlEditor.Text().length > 0,
                }),
              ),
              ui.settingsRow(
                {
                  id: "custom-key",
                  title: "API Key",
                  description: keychainAvailable
                    ? "可选；存入系统钥匙串，不写入插件存储或日志。"
                    : "可选；系统钥匙串不可用，请用环境变量 OPENCODE_AUTO_TITLE_API_KEY。",
                },
                ui.field({
                  editor: apiKeyEditor,
                  label: "API Key",
                  placeholder: keychainKeySet
                    ? "已存入钥匙串，留空保持不变"
                    : apiKeySet
                      ? "已配置，留空保持不变"
                      : keychainAvailable
                        ? "sk-…（保存后写入系统钥匙串）"
                        : "请使用环境变量",
                  secure: true,
                  w: 320,
                  disabled: busy || !keychainAvailable,
                  clearable: apiKeyEditor.Text().length > 0,
                }),
              ),
              ui.settingsRow(
                {
                  id: "custom-model",
                  title: "模型 ID",
                  description: "该端点支持的模型标识。",
                },
                ui.field({
                  editor: modelEditor,
                  label: "模型 ID",
                  placeholder: "gpt-5.4 / deepseek-chat / …",
                  mono: true,
                  w: 320,
                  disabled: busy,
                  clearable: modelEditor.Text().length > 0,
                }),
              ),
              ui.settingsRow(
                {
                  id: "custom-effort",
                  title: "推理强度",
                  description: "作为 reasoning_effort 发送。",
                },
                inlineSelect(view, {
                  key: EFFORT_TRIGGER_KEY,
                  label: "推理强度",
                  value: EFFORT_OPTIONS.find((option) => option.value === draft.custom.reasoningEffort)?.label ?? "关闭",
                  disabled: busy,
                  onPress: openEffortMenu,
                }),
              ),
          ])
        : null,

      ui.settingsList({ title: "模型消耗" }, [
        ui.settingsRow(
          { id: "usage-range", title: "统计区间", description: "仅统计插件发起的自定义模型调用。" },
          inlineSelect(view, {
            key: USAGE_RANGE_KEY,
            label: "统计区间",
            value: USAGE_LABELS[usageRange],
            disabled: !live || usageLoading,
            onPress: () => openUsageRangeMenu(!live || usageLoading),
          }),
        ),
        ui.settingsRow(
          {
            id: "usage-calls",
            title: "模型调用",
            description: `成功 ${formatCount(usage.successes)} 次 · 失败 ${formatCount(usage.failures)} 次`,
          },
          ui.text(`${formatCount(usage.requests)} 次`, { size: 13, weight: "medium", lineHeight: 20, color: "text-chrome" }),
        ),
        ui.settingsRow(
          { id: "usage-tokens", title: "Token 消耗", description: usageDescription },
          ui.text(`${usage.estimated ? "≈ " : ""}${formatCount(usage.totalTokens)}`, {
            size: 13,
            weight: "medium",
            lineHeight: 20,
            color: "text-chrome",
          }),
        ),
      ]),

      ui.row({ gap: 8, align: "center", justify: "end", w: "full" }, [
        ui.button({
          text: "恢复默认",
          variant: "neutral",
          size: "normal",
          disabled: busy || !saved,
          loading: resetting,
          onPress: view.Handler(() => reset()),
        }),
        ui.button({
          text: "保存",
          variant: "primary",
          size: "normal",
          disabled: busy,
          loading: saving,
          onPress: view.Handler(() => save()),
        }),
      ]),
    ])

    const previewPanel = ui.settingsList({}, [
      ui.settingsRow(
        { id: "preview-input", title: "预览内容", description: "输入消息或旧标题，检查生成结果。" },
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
          title: "生成预览",
          description: savedSnapshot.mode === "custom" ? "使用已保存的自定义模型。" : "使用已保存的本地规则。",
        },
        ui.button({
          text: previewLoading ? "处理中…" : "生成预览",
          variant: "neutral",
          size: "normal",
          loading: previewLoading,
          disabled: previewLoading || !live,
          onPress: view.Handler(() => runPreview()),
        }),
      ),
      ...previewRows,
    ])

    return ui.col({ w: "full", gap: 16 }, [
      !live
        ? ui.text("服务已离线，当前设置只读。", {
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
      settingsPanel,
      ui.collapsible(
        {
          key: "auto-title-preview-section",
          w: "full",
          title: "标题预览",
          icon: "speech-bubble",
          open: previewOpen,
          onToggle: view.Handler((event) => {
            previewOpen = Boolean(event.open)
            changed.Fire()
          }),
        },
        [previewPanel],
      ),
      ui.collapsible(
        {
          key: "auto-title-decisions-section",
          w: "full",
          title: "最近决策",
          icon: "clock",
          ...(decisions.length > 0 ? { badge: String(decisions.length) } : {}),
          open: decisionsOpen,
          onToggle: view.Handler((event) => {
            decisionsOpen = Boolean(event.open)
            changed.Fire()
            if (decisionsOpen) return loadDecisions()
          }),
        },
        [ui.settingsList({}, decisionRows)],
      ),
    ])
  }

  ctx.AddCommand({
    id: "open-settings",
    title: "会话自动命名：打开设置",
    description: "设置自动命名方式与自定义模型",
    keywords: "auto title 自动命名 会话标题 图标 预览 自定义模型",
    slash: { name: "auto-title" },
    run: () => Layout.OpenSettings(SETTINGS_PAGE_ID),
  })

  ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: "会话自动命名",
    description: "自动重命名新会话，统一标题格式。",
    icon: "speech-bubble",
    render: (view) => {
      const live = Server.IsLive()
      if (status === "ready" && !usageLoading && Date.now() - usageFetchedAt > 1500) {
        task.spawn(() => loadUsage(usageRange))
      }
      const editors = `${urlEditor.Version()}:${apiKeyEditor.Version()}:${modelEditor.Version()}:${previewEditor.Version()}`
      const usageKey = `${usageSummary.requests}:${usageSummary.successes}:${usageSummary.failures}:${usageSummary.inputTokens}:${usageSummary.outputTokens}:${usageSummary.totalTokens}:${usageSummary.estimated}`
      return view.Memo(
        "auto-title-settings",
        `${changed.Version()}:${live}:${editors}:${usageRange}:${usageLoading}:${usageError}:${usageKey}`,
        () => buildPage(view, live),
      )
    },
  })

  Server.Connected.Connect((online) => {
    if (!online) {
      changed.Fire()
      return
    }
    // Reconnect is the primary recovery trigger: restore the memory-only server key immediately.
    void resyncKey()
    if (status === "error") void loadConfig()
    else if (status === "ready") void loadDecisions()
  })

  task.spawn(async () => {
    await loadConfig()
  })
})
