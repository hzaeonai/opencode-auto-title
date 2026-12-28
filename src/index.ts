import { Plugin } from "@opencode/plugin"
import {
  API_KEY_MAX_LENGTH,
  DECISION_LIMIT,
  TITLE_MAX_LENGTH,
  apiKeyAllowedForUrl,
  appendDecision,
  buildCustomTitleUserPrompt,
  buildNativeTitlePrompt,
  cleanPromptText,
  clipText,
  formatTitlePreview,
  isCreationTitleWindow,
  isUntitledTitle,
  normalizeDecisions,
  normalizeOptions,
  parseSegmentedTitleResponse,
  readSessionState as readState,
  redactSensitiveText,
  splitSegmentedTitle,
  summarizeConversation,
  summarizeConversationDirection,
  summarizeTaskDirection,
  wasPresetTitleMarkedManual,
  type CustomModelConfig,
  type Options,
  type SessionState,
  type TitleDecision,
  type TitleMode,
} from "./lib.ts"
import { AutoTitleRpc } from "./rpc.ts"
import { createSafeStorage, detectHostCapabilities, registerHostHook, registerHostRpc, resolveHostLocation } from "./compat.ts"
import {
  USAGE_STORAGE_KEY,
  emptyUsageStore,
  estimateModelUsage,
  isUsageRange,
  normalizeUsageStore,
  recordUsage,
  summarizeUsage,
  type ModelUsage,
  type UsageCall,
  type UsageRange,
  type UsageStore,
  type UsageSummary,
} from "./usage.ts"

const SETTINGS_STORAGE_KEY = "settings:v2"
const DECISIONS_STORAGE_KEY = "decisions:v1"
const SESSION_STATE_PREFIX = "auto-title:v1:"
const BUILTIN_PENDING_WINDOW_MS = 90_000

// Each workspace loads its own plugin setup in the same server process. Keep the memory-only
// custom-model key process-wide so one workspace's Desktop RPC can authenticate all workspaces.
const RUNTIME_API_KEY_SLOT = Symbol.for("opencode-auto-title.runtimeApiKey")

function getRuntimeApiKey(): string {
  const value = (globalThis as unknown as Record<symbol, unknown>)[RUNTIME_API_KEY_SLOT]
  return typeof value === "string" ? value : ""
}

function setRuntimeApiKey(value: string): void {
  ;(globalThis as unknown as Record<symbol, unknown>)[RUNTIME_API_KEY_SLOT] = value
}

interface PendingLocalUpdate {
  title: string
  userCount?: number
  lastUserID?: string | null
  directionDigest?: readonly string[] | null
}

interface PendingTitleRuntime {
  nativeTitle: Map<string, number>
  userCount: Map<string, number>
  localUpdate: Map<string, PendingLocalUpdate>
  nativeDecision: Map<string, { mode: TitleMode; model: string; reason: string }>
}

const PENDING_TITLE_SLOT = Symbol.for("opencode-auto-title.pendingTitles")

// The host may deliver a session event to another workspace plugin instance in this process.
// Share title-provenance markers so an auto title is never mistaken for a human rename there.
function getPendingTitleRuntime(): PendingTitleRuntime {
  const slot = globalThis as unknown as Record<symbol, PendingTitleRuntime | undefined>
  slot[PENDING_TITLE_SLOT] ??= {
    nativeTitle: new Map(),
    userCount: new Map(),
    localUpdate: new Map(),
    nativeDecision: new Map(),
  }
  return slot[PENDING_TITLE_SLOT]!
}

interface SharedWriteRuntime {
  decisions: Promise<void>
  usage: Promise<void>
  decisionSeq: number
  states: Map<string, Promise<void>>
}

const SHARED_WRITE_SLOT = Symbol.for("opencode-auto-title.sharedWrites")

// Workspace plugins share one KV store, so read-modify-write for process-wide records must be
// serialized process-wide. Per-instance caches would overwrite newer records from other workspaces.
function getSharedWriteRuntime(): SharedWriteRuntime {
  const slot = globalThis as unknown as Record<symbol, SharedWriteRuntime | undefined>
  let runtime = slot[SHARED_WRITE_SLOT]
  if (!runtime) {
    runtime = { decisions: Promise.resolve(), usage: Promise.resolve(), decisionSeq: 0, states: new Map() }
    slot[SHARED_WRITE_SLOT] = runtime
  }
  runtime.states ??= new Map()
  return runtime
}

function sessionStateKey(sessionID: string): string {
  return `${SESSION_STATE_PREFIX}${sessionID}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sameDirectionDigest(a?: readonly string[], b?: readonly string[]): boolean {
  if (!a?.length && !b?.length) return true
  if (!a || !b || a.length !== b.length) return false
  return a.every((entry, index) => entry === b[index])
}

function customReady(custom: CustomModelConfig): boolean {
  return Boolean(custom.url.trim() && custom.model.trim())
}

function customEndpointCandidates(raw: string): string[] {
  let base = raw.trim()
  if (!base) return []
  if (!/^https?:\/\//i.test(base)) {
    const host = base.split("/")[0]?.split(":")[0]?.toLowerCase() ?? ""
    const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1"
    base = `${loopback ? "http" : "https"}://${base}`
  }
  base = base.replace(/\/+$/g, "")
  if (/\/chat\/completions$/i.test(base)) return [base]
  const candidates = [`${base}/chat/completions`]
  if (!/\/v\d+(?:\.\d+)?$/i.test(base)) candidates.push(`${base}/v1/chat/completions`)
  return [...new Set(candidates)]
}

function extractCustomText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return ""
  const data = payload as Record<string, any>
  const choice = Array.isArray(data.choices) ? data.choices[0] : undefined
  let content: unknown = choice?.message?.content ?? choice?.text ?? data.output_text ?? data.content
  if (Array.isArray(content)) {
    content = content
      .map((part: any) => {
        if (typeof part === "string") return part
        if (typeof part?.text === "string") return part.text
        if (typeof part?.content === "string") return part.content
        return ""
      })
      .join("")
  }
  if (typeof content === "string" && content.trim()) return content.trim()
  if (Array.isArray(data.output)) {
    const parts: string[] = []
    for (const item of data.output) {
      if (!item || typeof item !== "object") continue
      if (typeof item.text === "string") parts.push(item.text)
      if (Array.isArray(item.content)) {
        for (const part of item.content) {
          if (typeof part?.text === "string") parts.push(part.text)
        }
      }
    }
    if (parts.length > 0) return parts.join("\n").trim()
  }
  return ""
}

interface CustomTitleResult {
  text: string
  usage: ModelUsage
}

function providerUsage(data: unknown): ModelUsage | undefined {
  if (!data || typeof data !== "object") return undefined
  const usage = (data as Record<string, unknown>).usage
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return undefined
  const raw = usage as Record<string, unknown>
  const count = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
  const input = count(raw.prompt_tokens ?? raw.input_tokens)
  const output = count(raw.completion_tokens ?? raw.output_tokens)
  if (input === undefined || output === undefined) return undefined
  return { inputTokens: input, outputTokens: output, estimated: false }
}

async function requestCustomTitle(
  custom: CustomModelConfig,
  apiKey: string,
  userPrompt: string,
  timeoutMs: number = 20_000,
): Promise<CustomTitleResult> {
  const candidates = customEndpointCandidates(custom.url)
  if (candidates.length === 0) throw new Error("未配置模型 URL")
  if (!custom.model.trim()) throw new Error("未配置模型 ID")
  const messages = [
    { role: "system", content: buildNativeTitlePrompt(TITLE_MAX_LENGTH) },
    { role: "user", content: userPrompt },
  ]
  const body: Record<string, unknown> = {
    model: custom.model.trim(),
    messages,
    stream: false,
  }
  if (custom.reasoningEffort !== "off") body.reasoning_effort = custom.reasoningEffort
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`

  let lastError: unknown
  for (let index = 0; index < candidates.length; index += 1) {
    const endpoint = candidates[index]!
    if (apiKey && !apiKeyAllowedForUrl(endpoint)) {
      throw new Error("API Key 仅通过 HTTPS 或本机回环地址发送")
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      })
      const text = await response.text()
      if (!response.ok) {
        const detail = clipText(redactSensitiveText(text, [apiKey]), 240)
        const error = new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`) as Error & {
          status?: number
        }
        error.status = response.status
        throw error
      }
      let data: unknown
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error("自定义模型响应不是合法 JSON")
      }
      const content = extractCustomText(data)
      if (!content) throw new Error("自定义模型响应中没有文本内容")
      const usage =
        providerUsage(data) ??
        estimateModelUsage(messages.map((message) => message.content).join("\n"), content)
      return { text: content, usage }
    } catch (error) {
      const status = (error as { status?: unknown })?.status
      if (typeof status === "number" && (status === 404 || status === 405) && index < candidates.length - 1) {
        lastError = error
        continue
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`自定义模型请求超时（${timeoutMs} ms）`)
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError ?? new Error("无法连接自定义模型")
}

export default Plugin.define({
  id: "opencode-auto-title",
  async setup(ctx) {
    const baseOptions: Options = normalizeOptions(ctx.options)
    let options: Options = baseOptions
    let savedSettings = false
    const envApiKey = () => (process.env.OPENCODE_AUTO_TITLE_API_KEY ?? "").trim()
    const activeApiKey = () => getRuntimeApiKey() || envApiKey()
    const hasApiKey = () => activeApiKey().length > 0

    const disposedRef = { value: false }
    const log = (...parts: unknown[]) => {
      if (process.env.OPENCODE_AUTO_TITLE_DEBUG === "1") console.error("[opencode-auto-title]", ...parts)
    }
    const logError = (...parts: unknown[]) => {
      console.error("[opencode-auto-title]", ...parts)
    }

    // Probe the live host instead of assuming today's OpenCode shape. Optional surfaces
    // (storage, hooks, events, RPC) degrade independently so one renamed API cannot stop setup.
    const capabilities = detectHostCapabilities(ctx)
    const storage = createSafeStorage((ctx as { storage?: unknown }).storage)
    if (!capabilities.storage) {
      logError("host storage is unavailable or incomplete; using in-memory settings for this process")
    }

    const waitForActiveApiKey = async (timeoutMs: number): Promise<string> => {
      const deadline = Date.now() + timeoutMs
      while (!disposedRef.value) {
        const key = activeApiKey()
        if (key) return key
        const remaining = deadline - Date.now()
        if (remaining <= 0) return ""
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(50, remaining)))
      }
      return ""
    }

    const readStoredOptions = async (): Promise<Options | undefined> => {
      try {
        const stored = await storage.get(SETTINGS_STORAGE_KEY)
        if (stored && typeof stored === "object" && !Array.isArray(stored)) {
          const raw = stored as Record<string, unknown>
          const rawCustom =
            raw.custom && typeof raw.custom === "object" && !Array.isArray(raw.custom)
              ? (raw.custom as Record<string, unknown>)
              : {}
          const legacyKey = typeof rawCustom.apiKey === "string" ? rawCustom.apiKey.trim() : ""
          const normalized = normalizeOptions(raw)
          if (legacyKey) {
            if (!getRuntimeApiKey()) setRuntimeApiKey(legacyKey)
            try {
              await storage.set(SETTINGS_STORAGE_KEY, { ...normalized } as never)
            } catch (error) {
              logError("failed to remove legacy plaintext key:", errorMessage(error))
            }
          }
          return normalized
        }
      } catch (error) {
        logError("failed to read saved settings:", errorMessage(error))
      }
      return undefined
    }

    const initialSaved = await readStoredOptions()
    if (initialSaved) {
      options = initialSaved
      savedSettings = true
    }

    // Saved GUI/TUI overrides live in shared plugin storage, so every loaded workspace sees them immediately.
    const effectiveOptions = async (): Promise<Options> => (await readStoredOptions()) ?? baseOptions

    type SessionId = Parameters<typeof ctx.session.get>[0]["sessionID"]
    const asSessionId = (sessionID: string) => sessionID as SessionId
    type RuntimeSession = {
      id?: string
      parentID?: string | null
      title?: string | null
      location?: { directory?: string; workspaceID?: string | null } | null
      time?: { created?: number; updated?: number }
    }

    const pluginLocation = resolveHostLocation((ctx as { location?: unknown }).location)
    if (!capabilities.location) {
      logError("host location is unavailable; workspace title automation is disabled until the host exposes location.directory")
    }
    const pluginWorkspaceID = pluginLocation.workspaceID ?? undefined

    const sameLocation = (location: unknown): boolean => {
      if (!location || typeof location !== "object") return false
      const candidate = location as { directory?: unknown; workspaceID?: unknown }
      if (typeof candidate.directory !== "string" || candidate.directory !== pluginLocation.directory) return false
      const candidateWorkspaceID =
        typeof candidate.workspaceID === "string" && candidate.workspaceID ? candidate.workspaceID : undefined
      return candidateWorkspaceID === pluginWorkspaceID
    }

    const readDecisions = async (): Promise<TitleDecision[]> => {
      try {
        return normalizeDecisions(await storage.get(DECISIONS_STORAGE_KEY))
      } catch (error) {
        logError("storage.get decisions failed", errorMessage(error))
        return []
      }
    }

    const recordDecision = async (input: Omit<TitleDecision, "id" | "time"> & { time?: number }): Promise<void> => {
      const runtime = getSharedWriteRuntime()
      const time = input.time ?? Date.now()
      const decision: TitleDecision = {
        ...input,
        id: `${time.toString(36)}-${(runtime.decisionSeq += 1).toString(36)}`,
        time,
      }
      const write = runtime.decisions
        .catch(() => undefined)
        .then(async () => {
          let current: TitleDecision[]
          try {
            current = normalizeDecisions(await storage.get(DECISIONS_STORAGE_KEY))
          } catch (error) {
            logError("storage.get decisions failed", errorMessage(error))
            return
          }
          const next = appendDecision(current, decision, DECISION_LIMIT)
          try {
            await storage.set(DECISIONS_STORAGE_KEY, next as never)
          } catch (error) {
            logError("storage.set decisions failed", errorMessage(error))
          }
        })
      runtime.decisions = write
      await write
    }

    const loadState = async (sessionID: string): Promise<SessionState | undefined> => {
      let raw: unknown
      try {
        raw = await storage.get(sessionStateKey(sessionID))
      } catch (error) {
        logError("storage.get failed", sessionID, errorMessage(error))
        return undefined
      }
      return readState(raw)
    }

    const saveState = (sessionID: string, state: SessionState | undefined): void => {
      const snapshot = state ? { ...state } : undefined
      const runtime = getSharedWriteRuntime()
      const previous = runtime.states.get(sessionID) ?? Promise.resolve()
      const chain = previous
        .catch(() => undefined)
        .then(async () => {
          if (snapshot) await storage.set(sessionStateKey(sessionID), snapshot as never)
          else await storage.remove(sessionStateKey(sessionID))
        })
        .catch((error) => logError("storage.write failed", sessionID, errorMessage(error)))
      runtime.states.set(sessionID, chain)
    }

    const fetchSession = async (sessionID: string): Promise<RuntimeSession | undefined> => {
      try {
        return (await ctx.session.get({ sessionID: asSessionId(sessionID) })) as unknown as RuntimeSession
      } catch (error) {
        log("session.get failed", sessionID, errorMessage(error))
        return undefined
      }
    }

    const fetchMessages = async (sessionID: string): Promise<unknown[]> => {
      try {
        return (await ctx.session.context({ sessionID: asSessionId(sessionID) })) as unknown as unknown[]
      } catch (error) {
        logError("session.context failed", sessionID, errorMessage(error))
        return []
      }
    }

    const currentTitle = (session: RuntimeSession): string => {
      const raw = typeof session.title === "string" ? session.title.trim() : ""
      return isUntitledTitle(raw) ? "" : raw
    }

    const markManual = (sessionID: string, state: SessionState | undefined): void => {
      const now = Date.now()
      saveState(sessionID, {
        manual: true,
        createdAt: state?.createdAt ?? now,
        updatedAt: now,
      })
    }

    const markAuto = (
      sessionID: string,
      title: string,
      state: SessionState | undefined,
      userCount?: number,
      lastUserID?: string | null,
      directionDigest?: readonly string[] | null,
    ): void => {
      const now = Date.now()
      const next: SessionState = {
        autoTitle: title,
        manual: false,
        createdAt: state?.createdAt ?? now,
        updatedAt: now,
      }
      const count = typeof userCount === "number" ? userCount : state?.lastUserCount
      if (typeof count === "number") next.lastUserCount = Math.max(0, Math.round(count))
      if (typeof lastUserID === "string" && lastUserID.trim()) next.lastUserID = lastUserID.trim()
      else if (lastUserID === undefined && state?.lastUserID) next.lastUserID = state.lastUserID
      const digest = directionDigest === undefined ? state?.directionDigest : directionDigest
      if (digest?.length) next.directionDigest = [...digest]
      saveState(sessionID, next)
    }

    /** Provenance maps keep track of auto-generated vs manual titles without extra model calls. */
    const pending = getPendingTitleRuntime()
    const pendingNativeTitle = pending.nativeTitle
    const pendingUserCount = pending.userCount
    const pendingLocalUpdate = pending.localUpdate
    const pendingNativeDecision = pending.nativeDecision

    const applyLocalTitle = async (
      sessionID: string,
      title: string,
      expectedCurrent: string,
      userCount?: number,
      lastUserID?: string | null,
      allowManual = false,
      directionDigest?: readonly string[] | null,
    ): Promise<boolean> => {
      if (disposedRef.value || isUntitledTitle(title)) return false
      const fresh = await fetchSession(sessionID)
      if (!fresh || !sameLocation(fresh.location)) return false
      if (currentTitle(fresh) !== expectedCurrent) return false
      const before = await loadState(sessionID)
      if (before?.manual && !allowManual) return false
      if (title === expectedCurrent) {
        markAuto(sessionID, title, before, userCount, lastUserID, directionDigest)
        return true
      }

      pendingLocalUpdate.set(sessionID, { title, userCount, lastUserID, directionDigest })
      try {
        await ctx.session.update({ sessionID: asSessionId(sessionID), title })
      } catch (error) {
        if (pendingLocalUpdate.get(sessionID)?.title === title) pendingLocalUpdate.delete(sessionID)
        logError("session.update failed", sessionID, errorMessage(error))
        return false
      }

      if (pendingLocalUpdate.get(sessionID)?.title === title) pendingLocalUpdate.delete(sessionID)
      const latest = await loadState(sessionID)
      if (latest?.manual && !allowManual) return false
      if (latest?.autoTitle !== title) markAuto(sessionID, title, latest, userCount, lastUserID, directionDigest)
      return true
    }

    const rememberPresetTitle = (sessionID: string, title: string, state?: SessionState): void => {
      const now = Date.now()
      saveState(sessionID, {
        manual: false,
        presetTitle: title,
        createdAt: state?.createdAt ?? now,
        updatedAt: now,
      })
      log("preset title recorded", sessionID, JSON.stringify(title))
    }

    const handleCreated = async (sessionID: string, title: string): Promise<void> => {
      if (disposedRef.value || !sessionID) return
      const clean = typeof title === "string" ? title.trim() : ""
      if (isUntitledTitle(clean)) return
      if (!(await effectiveOptions()).enabled) return
      const session = await fetchSession(sessionID)
      if (!session || !sameLocation(session.location)) return
      const state = await loadState(sessionID)
      if (state?.manual || state?.autoTitle) return
      rememberPresetTitle(sessionID, clean, state)
    }

    const handleRenamed = async (sessionID: string, title: string): Promise<void> => {
      if (disposedRef.value || !sessionID) return
      if (!(await effectiveOptions()).enabled) return
      const clean = typeof title === "string" ? title.trim() : ""
      const now = Date.now()
      let state = await loadState(sessionID)

      if (isUntitledTitle(clean)) {
        pendingNativeTitle.delete(sessionID)
        pendingUserCount.delete(sessionID)
        pendingLocalUpdate.delete(sessionID)
        pendingNativeDecision.delete(sessionID)
        if (state) {
          saveState(sessionID, {
            manual: false,
            createdAt: state.createdAt,
            updatedAt: now,
          })
        }
        return
      }

      const localPending = pendingLocalUpdate.get(sessionID)
      if (localPending?.title === clean) {
        pendingLocalUpdate.delete(sessionID)
        markAuto(
          sessionID,
          clean,
          state,
          localPending.userCount,
          localPending.lastUserID,
          localPending.directionDigest,
        )
        log("auto-title", sessionID, JSON.stringify(clean))
        return
      }

      const nativeAt = pendingNativeTitle.get(sessionID)
      if (nativeAt !== undefined) {
        pendingNativeTitle.delete(sessionID)
        const nativeDecision = pendingNativeDecision.get(sessionID)
        pendingNativeDecision.delete(sessionID)
        const userCount = pendingUserCount.get(sessionID)
        pendingUserCount.delete(sessionID)
        if (now - nativeAt <= BUILTIN_PENDING_WINDOW_MS) {
          const parsed = parseSegmentedTitleResponse(clean, TITLE_MAX_LENGTH)
          if (parsed.kind === "title") {
            if (parsed.value === clean) {
              markAuto(sessionID, clean, state, userCount)
              await recordDecision({
                sessionID,
                previousTitle: state?.autoTitle && state.autoTitle !== clean ? state.autoTitle : "",
                title: clean,
                action: "renamed",
                mode: nativeDecision?.mode ?? "local",
                model: nativeDecision?.model ?? "",
                reason: nativeDecision?.reason ?? "首次命名 · 原生 title 调用",
              })
              return
            }
            const updated = await applyLocalTitle(sessionID, parsed.value, clean, userCount)
            if (updated) {
              await recordDecision({
                sessionID,
                previousTitle: clean,
                title: parsed.value,
                action: "renamed",
                mode: nativeDecision?.mode ?? "local",
                model: nativeDecision?.model ?? "",
                reason: "规范化原生标题 · 修正格式",
              })
              log("normalized-native-title", sessionID, JSON.stringify({ from: clean, to: parsed.value }))
              return
            }
          }
        }
      }

      if (!state?.manual && state?.presetTitle === clean && !state?.autoTitle) return
      if (!state) {
        const session = await fetchSession(sessionID)
        if (isCreationTitleWindow(session?.time?.created, now)) {
          rememberPresetTitle(sessionID, clean)
          return
        }
      }
      if (state?.autoTitle === clean) return
      markManual(sessionID, state)
    }

    const readUsageStore = async (): Promise<UsageStore> => {
      try {
        return normalizeUsageStore(await storage.get(USAGE_STORAGE_KEY))
      } catch {
        return emptyUsageStore()
      }
    }

    const persistUsage = (call: UsageCall): Promise<void> => {
      const runtime = getSharedWriteRuntime()
      const write = runtime.usage
        .catch(() => undefined)
        .then(async () => {
          let store: UsageStore
          try {
            store = normalizeUsageStore(await storage.get(USAGE_STORAGE_KEY))
          } catch {
            return
          }
          const next = recordUsage(store, call)
          try {
            await storage.set(USAGE_STORAGE_KEY, next as never)
          } catch {
            // Usage accounting is best-effort and must never break title generation.
          }
        })
      runtime.usage = write
      return write
    }

    const recordUsageCall = async (call: UsageCall): Promise<void> => {
      try {
        await persistUsage(call)
      } catch {
        // Statistics are independent from naming results.
      }
    }

    const callCustomModel = async (custom: CustomModelConfig, userPrompt: string): Promise<string> => {
      try {
        const sentKey = activeApiKey()
        let response
        try {
          response = await requestCustomTitle(custom, sentKey, userPrompt)
        } catch (error) {
          const status = (error as { status?: unknown })?.status
          // A server VM hot reload clears its memory-only key; the GUI resyncs it on reconnect or on demand.
          if (sentKey || status !== 401) throw error
          const recoveredKey = await waitForActiveApiKey(1800)
          if (!recoveredKey) throw error
          response = await requestCustomTitle(custom, recoveredKey, userPrompt)
        }
        await recordUsageCall({ at: Date.now(), ok: true, usage: response.usage })
        return response.text
      } catch (error) {
        await recordUsageCall({ at: Date.now(), ok: false })
        throw new Error(redactSensitiveText(errorMessage(error), [activeApiKey()]))
      }
    }

    const handleIdle = async (sessionID: string): Promise<void> => {
      if (disposedRef.value) return
      const config = await effectiveOptions()
      if (!config.enabled) return
      const session = await fetchSession(sessionID)
      if (!session || !sameLocation(session.location)) return
      if (session.parentID && !config.includeChildren) return

      const current = currentTitle(session)
      let state = await loadState(sessionID)
      if (current && wasPresetTitleMarkedManual(state, session.time?.created, current)) {
        state = {
          manual: false,
          presetTitle: current,
          createdAt: state?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
        }
        saveState(sessionID, state)
        log("reclassified preset title", sessionID, JSON.stringify(current))
      }

      if (current) {
        // Custom mode only: at task completion, update top-level non-manual titles with the custom model.
        if (
          session.parentID ||
          config.mode !== "custom" ||
          !config.autoUpdate ||
          !customReady(config.custom) ||
          state?.manual
        ) {
          return
        }
        const nativeAt = pendingNativeTitle.get(sessionID)
        if (nativeAt !== undefined) {
          if (Date.now() - nativeAt <= BUILTIN_PENDING_WINDOW_MS) return
          pendingNativeTitle.delete(sessionID)
          pendingUserCount.delete(sessionID)
          pendingNativeDecision.delete(sessionID)
        }
        const progress =
          state && (state.lastUserCount !== undefined || state.lastUserID !== undefined)
            ? { lastUserCount: state.lastUserCount, lastUserID: state.lastUserID, updatedAt: state.updatedAt }
            : state?.presetTitle
              ? { lastUserCount: 0 }
              : undefined
        const direction = summarizeTaskDirection(
          await fetchMessages(sessionID),
          progress,
          state?.directionDigest,
        )
        if (!direction.taskText) {
          // No model call is needed when no new task completed, but keep a first rolling digest
          // for existing auto-managed sessions so a later compaction cannot erase their history.
          if (direction.digest.length && !sameDirectionDigest(state?.directionDigest, direction.digest)) {
            const latest = await loadState(sessionID)
            if (latest && !latest.manual) {
              saveState(sessionID, { ...latest, directionDigest: direction.digest })
            }
          }
          return
        }
        const count = Math.max(1, direction.userCount)
        const lastUserID = direction.latestUserID ?? null
        try {
          const raw = await callCustomModel(
            config.custom,
            buildCustomTitleUserPrompt({
              currentTitle: current,
              directionText: direction.directionText,
            }),
          )
          if (disposedRef.value) return
          const parsed = parseSegmentedTitleResponse(raw, TITLE_MAX_LENGTH, { allowKeep: true })
          if (parsed.kind === "keep" || (parsed.kind === "title" && parsed.value === current)) {
            // The model call can take seconds. Revalidate the live title and provenance before
            // recording KEEP so a concurrent human rename is never overwritten by stale state.
            const fresh = await fetchSession(sessionID)
            if (!fresh || !sameLocation(fresh.location) || currentTitle(fresh) !== current) return
            const latest = await loadState(sessionID)
            if (latest?.manual) return
            markAuto(sessionID, current, latest, count, lastUserID, direction.digest)
            await recordDecision({
              sessionID,
              previousTitle: current,
              title: current,
              action: "kept",
              mode: "custom",
              model: config.custom.model,
              reason:
                parsed.kind === "title"
                  ? "任务结束评估 · 模型返回相同标题"
                  : "任务结束评估 · 模型选择保持",
            })
            log("auto-update keep", sessionID, JSON.stringify(current))
            return
          }
          if (parsed.kind === "title") {
            const updated = await applyLocalTitle(
              sessionID,
              parsed.value,
              current,
              count,
              lastUserID,
              false,
              direction.digest,
            )
            if (updated) {
              await recordDecision({
                sessionID,
                previousTitle: current,
                title: parsed.value,
                action: "renamed",
                mode: "custom",
                model: config.custom.model,
                reason: "任务结束评估 · 模型更新标题",
              })
              log("auto-update title", sessionID, JSON.stringify({ from: current, to: parsed.value }))
            }
            return
          }
          await recordDecision({
            sessionID,
            previousTitle: current,
            title: current,
            action: "failed",
            mode: "custom",
            model: config.custom.model,
            reason: "任务结束评估 · 返回格式无效，保持原标题",
          })
        } catch (error) {
          if (disposedRef.value) return
          await recordDecision({
            sessionID,
            previousTitle: current,
            title: current,
            action: "failed",
            mode: "custom",
            model: config.custom.model,
            reason: `任务结束评估 · 请求失败：${clipText(errorMessage(error), 160)}`,
          })
          logError("custom auto-update failed:", errorMessage(error))
        }
        return
      }

      // Untitled session: wait for an in-flight native/custom title; otherwise fill locally or with custom model.
      const nativeAt = pendingNativeTitle.get(sessionID)
      if (nativeAt !== undefined) {
        if (Date.now() - nativeAt <= BUILTIN_PENDING_WINDOW_MS) return
        pendingNativeTitle.delete(sessionID)
        pendingUserCount.delete(sessionID)
        pendingNativeDecision.delete(sessionID)
      }

      const messages = await fetchMessages(sessionID)
      const summary = summarizeConversation(messages)
      const rawSource = summary.firstUserText || summary.recentText
      const source = cleanPromptText(rawSource)
      if (!source) return
      const count = Math.max(1, summary.userCount)

      let title: string | undefined
      let sourceKind = "local-title"
      let customFallback = false
      if (config.mode === "custom" && customReady(config.custom)) {
        try {
          const raw = await callCustomModel(
            config.custom,
            buildCustomTitleUserPrompt({ firstUserText: rawSource }),
          )
          const parsed = parseSegmentedTitleResponse(raw, TITLE_MAX_LENGTH)
          if (parsed.kind === "title") {
            title = parsed.value
            sourceKind = "custom-title"
          } else {
            customFallback = true
          }
        } catch (error) {
          customFallback = true
          logError("custom child title failed; using local title:", errorMessage(error))
        }
      }
      if (!title) {
        const parsed = parseSegmentedTitleResponse(source, TITLE_MAX_LENGTH)
        if (parsed.kind === "title") title = parsed.value
      }
      if (!title) return
      const ok = await applyLocalTitle(sessionID, title, "", count)
      if (ok) {
        const customTitle = sourceKind === "custom-title"
        await recordDecision({
          sessionID,
          previousTitle: "",
          title,
          action: "renamed",
          mode: customTitle ? "custom" : "local",
          model: customTitle ? config.custom.model : "",
          reason: customTitle
            ? "首次命名 · 自定义模型"
            : customFallback
              ? "首次命名 · 自定义失败，回退本地规则"
              : config.mode === "custom"
                ? "首次命名 · 自定义未就绪，使用本地规则"
                : "首次命名 · 本地规则",
        })
        log(sourceKind, sessionID, JSON.stringify(title))
      }
    }

    const LEGACY_NORMALIZED_REASON = "规范化原生标题 · 修正格式"

    /** Re-run the improved local formatter for still plugin-managed titles that the old fallback mangled. */
    const repairLegacyNormalizedTitles = async (): Promise<void> => {
      if (disposedRef.value) return
      const decisions = await readDecisions()
      const checked = new Set<string>()
      for (const decision of decisions) {
        if (checked.size >= 20) break
        if (
          decision.mode !== "local" ||
          decision.action !== "renamed" ||
          decision.reason !== LEGACY_NORMALIZED_REASON ||
          !decision.previousTitle ||
          !decision.title ||
          checked.has(decision.sessionID)
        ) {
          continue
        }
        checked.add(decision.sessionID)
        const state = await loadState(decision.sessionID)
        if (!state || state.manual || state.autoTitle !== decision.title) continue
        const parsed = parseSegmentedTitleResponse(decision.previousTitle, TITLE_MAX_LENGTH)
        if (parsed.kind !== "title" || parsed.value === decision.title) continue
        const updated = await applyLocalTitle(decision.sessionID, parsed.value, decision.title)
        if (!updated) continue
        await recordDecision({
          sessionID: decision.sessionID,
          previousTitle: decision.title,
          title: parsed.value,
          action: "renamed",
          mode: "local",
          model: "",
          reason: "修正旧版规范化标题 · 精简重排",
        })
        log("repaired legacy normalized title", decision.sessionID, JSON.stringify({ from: decision.title, to: parsed.value }))
      }
    }

    const persistOptions = async (next: Options, persist: boolean): Promise<void> => {
      const sanitized = normalizeOptions(next)
      if (persist) await storage.set(SETTINGS_STORAGE_KEY, { ...sanitized } as never)
      else await storage.remove(SETTINGS_STORAGE_KEY)
      options = sanitized
      savedSettings = persist
    }

    const rpcHandlers = {
      getConfig: async () => {
        const stored = await readStoredOptions()
        options = stored ?? baseOptions
        savedSettings = Boolean(stored)
        return { options, saved: savedSettings, apiKeySet: hasApiKey() }
      },
      updateConfig: async (input: any) => {
        const next = normalizeOptions(input?.options)
        await persistOptions(next, true)
        log("settings updated", JSON.stringify(next))
        return { options }
      },
      resetConfig: async () => {
        setRuntimeApiKey("")
        await persistOptions(baseOptions, false)
        log("settings reset to config")
        return { options }
      },
      setApiKey: async (input: any) => {
        const raw = typeof input?.apiKey === "string" ? input.apiKey.trim() : ""
        if (raw && (Buffer.byteLength(raw, "utf8") > API_KEY_MAX_LENGTH || /[\r\n\x00]/.test(raw))) {
          throw new Error("API Key 格式无效")
        }
        setRuntimeApiKey(raw)
        return { apiKeySet: hasApiKey() }
      },
      previewTitle: async (input: any) => {
        const text = typeof input?.text === "string" ? input.text.trim() : ""
        const started = Date.now()
        const elapsed = () => Math.max(0, Date.now() - started)
        const config = await effectiveOptions()
        const fail = (mode: "local" | "custom", message: string, model = "") => ({
          mode,
          action: "error",
          before: text,
          title: "",
          icon: "",
          subject: "",
          goal: "",
          error: message,
          model,
          latencyMs: elapsed(),
        })
        if (!text) {
          return fail(config.mode, "请输入标题或消息文本", config.mode === "custom" ? config.custom.model : "")
        }
        if (config.mode === "custom") {
          if (!customReady(config.custom)) {
            return fail("custom", "自定义模式尚未填写模型 URL 和模型 ID，请先配置并保存", config.custom.model)
          }
          try {
            const raw = await callCustomModel(
            config.custom,
            buildCustomTitleUserPrompt({ firstUserText: text }),
            )
            const parsed = parseSegmentedTitleResponse(raw, TITLE_MAX_LENGTH)
            if (parsed.kind !== "title") return fail("custom", "自定义模型没有返回可用的标题", config.custom.model)
            const segmented = splitSegmentedTitle(parsed.value)
            return {
              mode: "custom",
              action: "title",
              before: text,
              title: segmented.title,
              icon: segmented.icon,
              subject: segmented.subject,
              goal: segmented.goal,
              error: "",
              model: config.custom.model,
              latencyMs: elapsed(),
            }
          } catch (error) {
            return fail("custom", errorMessage(error), config.custom.model)
          }
        }
        const formatted = formatTitlePreview(text, TITLE_MAX_LENGTH)
        if (!formatted) return fail("local", "无法规范化输入内容")
        return {
          mode: "local",
          action: "title",
          before: formatted.before,
          title: formatted.title,
          icon: formatted.icon,
          subject: formatted.subject,
          goal: formatted.goal,
          error: "",
          model: "",
          latencyMs: 0,
        }
      },
      normalizeSession: async (input: any) => {
        const sessionID = typeof input?.sessionID === "string" ? input.sessionID.trim() : ""
        if (!sessionID) return { action: "error", title: "", error: "缺少会话 ID" }
        const session = await fetchSession(sessionID)
        if (!session || !sameLocation(session.location)) {
          return { action: "error", title: "", error: "找不到当前项目中的这个会话" }
        }
        const config = await effectiveOptions()
        const current = currentTitle(session)
        const state = await loadState(sessionID)
        const messages = await fetchMessages(sessionID)
        const summary = summarizeConversation(messages)
        const direction = summarizeConversationDirection(messages, state?.directionDigest)
        const rawSource = summary.firstUserText || summary.recentText
        const count = Math.max(1, summary.userCount)

        let nextTitle: string | undefined
        let keep = false
        let decisionMode: TitleMode = "local"
        let decisionModel = ""
        let decisionReason = "手动规范 · 本地格式化"
        if (config.mode === "custom" && customReady(config.custom)) {
          decisionMode = "custom"
          decisionModel = config.custom.model
          decisionReason = "手动规范 · 模型更新标题"
          try {
            const raw = await callCustomModel(
              config.custom,
              buildCustomTitleUserPrompt({
                firstUserText: rawSource || current,
                currentTitle: current || undefined,
                directionText: current ? direction.directionText : undefined,
              }),
            )
            const parsed = parseSegmentedTitleResponse(raw, TITLE_MAX_LENGTH, { allowKeep: Boolean(current) })
            if (parsed.kind === "keep") {
              keep = true
              decisionReason = "手动规范 · 模型选择保持"
            } else if (parsed.kind === "title") {
              nextTitle = parsed.value
            } else {
              throw new Error("自定义模型没有返回可用的标题")
            }
          } catch (error) {
            decisionMode = "local"
            decisionModel = ""
            decisionReason = "手动规范 · 自定义失败，回退本地格式化"
            logError("custom rename failed; using local format:", errorMessage(error))
          }
        }
        if (!keep && !nextTitle) {
          const source = current || cleanPromptText(rawSource)
          if (!source) {
            return { action: "error", title: "", error: "这个会话还没有可用于命名的文本" }
          }
          const parsed = parseSegmentedTitleResponse(source, TITLE_MAX_LENGTH)
          if (parsed.kind !== "title") {
            return { action: "error", title: "", error: "无法生成标题" }
          }
          nextTitle = parsed.value
        }
        if (keep) {
          markAuto(sessionID, current, state, count)
          await recordDecision({
            sessionID,
            previousTitle: current,
            title: current,
            action: "kept",
            mode: decisionMode,
            model: decisionModel,
            reason: decisionReason,
          })
          return { action: "keep", title: current, error: "" }
        }
        if (!nextTitle) return { action: "error", title: "", error: "无法生成标题" }
        if (nextTitle === current) {
          markAuto(sessionID, current, state, count)
          await recordDecision({
            sessionID,
            previousTitle: current,
            title: current,
            action: "kept",
            mode: decisionMode,
            model: decisionModel,
            reason:
              decisionReason === "手动规范 · 模型更新标题"
                ? "手动规范 · 模型返回相同标题"
                : decisionReason === "手动规范 · 本地格式化"
                  ? "手动规范 · 标题已符合格式"
                  : decisionReason,
          })
          return { action: "keep", title: current, error: "" }
        }
        // Explicit user action from the GUI/TUI: only hand this session to automatic management after
        // the rename succeeds, so a failed update never silently drops manual-title protection.
        const updated = await applyLocalTitle(sessionID, nextTitle, current, count, undefined, true)
        if (!updated) {
          return {
            action: "error",
            title: "",
            error: "标题未更新：会话标题在生成期间发生了变化",
          }
        }
        await recordDecision({
          sessionID,
          previousTitle: current,
          title: nextTitle,
          action: "renamed",
          mode: decisionMode,
          model: decisionModel,
          reason: decisionReason,
        })
        return { action: "title", title: nextTitle, error: "" }
      },
      listSessions: async (input: any) => {
        const requested = typeof input?.limit === "number" && Number.isFinite(input.limit) ? input.limit : 12
        const limit = Math.min(50, Math.max(1, Math.round(requested)))
        const sessions: Array<{
          id: string
          title: string
          parentID: string
          status: "auto" | "manual" | "untracked" | "untitled"
          autoTitle: string
          updatedAt: number
        }> = []
        try {
          const page = (await ctx.session.list({
            directory: pluginLocation.directory,
            limit,
          })) as unknown
          const list = Array.isArray(page)
            ? page
            : Array.isArray((page as { data?: unknown })?.data)
              ? (page as { data: unknown[] }).data
              : []
          for (const item of list) {
            if (!item || typeof item !== "object") continue
            const session = item as RuntimeSession
            if (!sameLocation(session.location)) continue
            const id = typeof session.id === "string" ? session.id : ""
            if (!id) continue
            const rawTitle = typeof session.title === "string" ? session.title.trim() : ""
            const untitled = isUntitledTitle(rawTitle)
            const state = await loadState(id)
            const status = untitled
              ? "untitled"
              : state?.manual
                ? "manual"
                : state?.autoTitle === rawTitle
                  ? "auto"
                  : "untracked"
            const updatedRaw = Number(session.time?.updated ?? 0)
            sessions.push({
              id,
              title: untitled ? "" : rawTitle,
              parentID: typeof session.parentID === "string" ? session.parentID : "",
              status,
              autoTitle: state?.autoTitle ?? "",
              updatedAt: Number.isFinite(updatedRaw) && updatedRaw > 0 ? Math.round(updatedRaw) : 0,
            })
          }
        } catch (error) {
          log("session.list failed", errorMessage(error))
        }
        sessions.sort((left, right) => right.updatedAt - left.updatedAt)
        return { sessions: sessions.slice(0, limit) }
      },
      listDecisions: async (input: any) => {
        const requested = typeof input?.limit === "number" && Number.isFinite(input.limit) ? input.limit : 20
        const limit = Math.min(50, Math.max(1, Math.round(requested)))
        const requestedOffset = typeof input?.offset === "number" && Number.isFinite(input.offset) ? input.offset : 0
        const offset = Math.max(0, Math.round(requestedOffset))
        const items = await readDecisions()
        const page = items.slice(offset, offset + limit)
        return { decisions: page, total: items.length, offset, hasMore: offset + page.length < items.length }
      },
      getUsage: async (input: any): Promise<UsageSummary> => {
        const range: UsageRange = isUsageRange(input?.range) ? input.range : "today"
        return summarizeUsage(await readUsageStore(), range, Date.now())
      },
    }

    const registrations: Array<{ dispose: () => Promise<void> | void }> = []

    // Title hook: local mode reuses OpenCode's single native call; custom mode calls the configured model instead.
    const titleRegistration = await registerHostHook(
      ctx.session,
      "title",
      async (event) => {
        if (!event || typeof event !== "object" || disposedRef.value || event.result !== undefined) return
        const config = await effectiveOptions()
        if (!config.enabled) return
        const sessionID = String(event.sessionID)
        const session = await fetchSession(sessionID)
        if (!session || !sameLocation(session.location)) return
        pendingNativeTitle.set(sessionID, Date.now())
        pendingNativeDecision.set(sessionID, {
          mode: "local",
          model: "",
          reason:
            config.mode === "custom"
              ? "首次命名 · 自定义未就绪，使用原生标题"
              : "首次命名 · 原生 title 调用",
        })

        if (config.mode === "custom" && customReady(config.custom)) {
          pendingNativeDecision.set(sessionID, {
            mode: "custom",
            model: config.custom.model,
            reason: "首次命名 · 自定义模型",
          })
          try {
            const summary = summarizeConversation(await fetchMessages(sessionID))
            pendingUserCount.set(sessionID, Math.max(1, summary.userCount))
            const rawSource = summary.firstUserText || summary.recentText
            const source = cleanPromptText(rawSource) || rawSource
            if (!source) throw new Error("没有可用于标题的消息文本")
            const raw = await callCustomModel(
            config.custom,
            buildCustomTitleUserPrompt({ firstUserText: source }),
            )
            const parsed = parseSegmentedTitleResponse(raw, TITLE_MAX_LENGTH)
            if (parsed.kind !== "title") throw new Error("自定义模型没有返回可用的标题")
            event.result = parsed.value
            log("custom title set", sessionID, JSON.stringify(parsed.value))
          } catch (error) {
            // Leave event.system untouched so OpenCode's native title call runs as fallback.
            pendingNativeDecision.set(sessionID, {
              mode: "local",
              model: "",
              reason: "首次命名 · 自定义失败，回退原生标题",
            })
            logError("custom title failed; falling back to native title:", errorMessage(error))
          }
          return
        }

        pendingUserCount.set(sessionID, 1)
        // A changed system-prompt shape leaves the host's native title request untouched.
        if (!Array.isArray(event.system)) return
        event.system.splice(0, event.system.length, {
          type: "text",
          text: buildNativeTitlePrompt(TITLE_MAX_LENGTH),
        })
        log("native title prompt replaced", sessionID)
      },
      (error) => logError("title hook registration failed; continuing without automatic title hook:", errorMessage(error)),
    )
    if (titleRegistration) registrations.push(titleRegistration)

    // Zero-cost local fallback: child sessions (where native title never runs) and missing titles.
    // This hook is experimental; a host that rejects it must not prevent the title hook or RPC from loading.
    const idleRegistration = await registerHostHook(
      ctx.session,
      "experimental.idle",
      (event) => {
        if (disposedRef.value || !event || typeof event !== "object") return
        void handleIdle(String(event.sessionID)).catch((error) =>
          log("local idle naming failed", errorMessage(error)),
        )
      },
      (error) =>
        logError("experimental.idle hook registration failed; continuing without local idle fallback:", errorMessage(error)),
    )
    if (idleRegistration) registrations.push(idleRegistration)

    const controller = new AbortController()
    if (!capabilities.eventSubscribe) {
      logError("host event.subscribe is unavailable; session event tracking is disabled")
    } else void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.created", "session.renamed", "session.deleted"],
          signal: controller.signal,
        })) {
          if (disposedRef.value) break
          const rawEvent = event as unknown as {
            type?: string
            location?: unknown
            data?: { sessionID?: unknown; title?: unknown }
          }
          const sessionID = typeof rawEvent.data?.sessionID === "string" ? rawEvent.data.sessionID : ""
          if (!sessionID) continue

          if (rawEvent.type === "session.deleted") {
            if (rawEvent.location && !sameLocation(rawEvent.location)) continue
            if (!pendingNativeTitle.has(sessionID)) {
              const persisted = await loadState(sessionID)
              if (!persisted) continue
            }
            pendingNativeTitle.delete(sessionID)
            pendingUserCount.delete(sessionID)
            pendingLocalUpdate.delete(sessionID)
            pendingNativeDecision.delete(sessionID)
            saveState(sessionID, undefined)
            log("removed-state", sessionID)
            continue
          }

          if (rawEvent.type === "session.created") {
            const createdTitle = typeof rawEvent.data?.title === "string" ? rawEvent.data.title : ""
            if (isUntitledTitle(createdTitle)) continue
            const session = await fetchSession(sessionID)
            if (!session || !sameLocation(session.location)) continue
            await handleCreated(sessionID, createdTitle)
            continue
          }

          const title = typeof rawEvent.data?.title === "string" ? rawEvent.data.title : ""
          if (rawEvent.location) {
            if (!sameLocation(rawEvent.location)) {
              const session = await fetchSession(sessionID)
              if (!session || !sameLocation(session.location)) continue
            }
          } else {
            const session = await fetchSession(sessionID)
            if (!session || !sameLocation(session.location)) continue
          }
          await handleRenamed(sessionID, title)
        }
      } catch (error) {
        if (!controller.signal.aborted) logError("session event subscription failed", errorMessage(error))
      }
    })()

    // RPC powers the desktop settings page and TUI menu; losing it must not stop title automation.
    const rpcRegistration = await registerHostRpc(
      ctx.rpc,
      AutoTitleRpc,
      rpcHandlers,
      (error) => logError("rpc registration failed", errorMessage(error)),
    )
    if (rpcRegistration) registrations.push(rpcRegistration)

    void repairLegacyNormalizedTitles().catch((error) => log("legacy title repair failed", errorMessage(error)))
    log("ready", JSON.stringify({ location: pluginLocation.directory, options, savedSettings }))

    return async () => {
      disposedRef.value = true
      controller.abort()
      for (const registration of registrations) {
        try {
          await registration.dispose()
        } catch (error) {
          log("hook dispose failed", errorMessage(error))
        }
      }
      const runtime = getSharedWriteRuntime()
      await Promise.allSettled([...runtime.states.values(), runtime.decisions, runtime.usage])
    }
  },
})
