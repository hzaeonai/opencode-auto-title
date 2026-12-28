export const TITLE_MAX_LENGTH = 30

export type TitleMode = "local" | "custom"
export type ReasoningEffort = "off" | "low" | "medium" | "high"

export interface TitleCategory {
  readonly icon: string
  readonly topics: string
  readonly label: string
  readonly example: string
}

/** Shared by the title prompt, README and settings reference. */
export const TITLE_CATEGORIES: readonly TitleCategory[] = [
  { icon: "💻", topics: "coding/fix/refactor", label: "编码 / 修复 / 重构", example: "💻 WebSocket 重连｜Bug 修复" },
  { icon: "🏗️", topics: "architecture/design/planning", label: "架构 / 设计 / 规划", example: "🏗️ 多租户权限｜模型设计" },
  { icon: "🔍", topics: "research/debugging/diagnosis", label: "调研 / 排查 / 诊断", example: "🔍 登录接口 500｜鉴权中间件排查" },
  { icon: "🧪", topics: "experiment/test/validation", label: "实验 / 测试 / 验证", example: "🧪 重试策略｜实验验证" },
  { icon: "📝", topics: "docs/writing/organizing", label: "文档 / 写作 / 整理", example: "📝 安装说明｜文档整理" },
  { icon: "📊", topics: "report/analysis/summary", label: "报告 / 分析 / 总结", example: "📊 本月进展｜汇报材料" },
  { icon: "📚", topics: "learning/tutorial", label: "学习 / 教程", example: "📚 TypeScript 泛型｜学习笔记" },
  { icon: "💬", topics: "everyday/other", label: "日常 / 其他", example: "💬 日常对话｜简短寒暄" },
]

export interface CustomModelConfig {
  url: string
  model: string
  reasoningEffort: ReasoningEffort
}

export interface Options {
  mode: TitleMode
  enabled: boolean
  includeChildren: boolean
  autoUpdate: boolean
  custom: CustomModelConfig
}

const DEFAULT_CUSTOM: CustomModelConfig = {
  url: "",
  model: "",
  reasoningEffort: "off",
}

export const DEFAULT_OPTIONS: Readonly<Options> = Object.freeze({
  mode: "local",
  enabled: true,
  includeChildren: true,
  autoUpdate: true,
  custom: DEFAULT_CUSTOM,
})

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

export function normalizeOptions(raw: unknown): Options {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const rawCustom =
    input.custom && typeof input.custom === "object" ? (input.custom as Record<string, unknown>) : {}
  const effort = rawCustom.reasoningEffort
  return {
    mode: input.mode === "custom" ? "custom" : "local",
    enabled: typeof input.enabled === "boolean" ? input.enabled : DEFAULT_OPTIONS.enabled,
    includeChildren:
      typeof input.includeChildren === "boolean" ? input.includeChildren : DEFAULT_OPTIONS.includeChildren,
    autoUpdate: typeof input.autoUpdate === "boolean" ? input.autoUpdate : DEFAULT_OPTIONS.autoUpdate,
    custom: {
      url: textField(rawCustom.url),
      model: textField(rawCustom.model),
      reasoningEffort:
        effort === "low" || effort === "medium" || effort === "high" || effort === "off" ? effort : "off",
    },
  }
}

/**
 * Replacement system prompt for OpenCode's single native title request.
 * It is shorter than the built-in title prompt and adds the icon + segmented format,
 * so the host still makes exactly one title call and its prompt tokens do not grow.
 */
export function buildNativeTitlePrompt(maxLength: number = TITLE_MAX_LENGTH): string {
  const limit = Math.max(12, Math.round(maxLength))
  const iconGuide = TITLE_CATEGORIES.map((category) => `${category.icon} ${category.topics}`).join("; ")
  return `You name conversations so the user can scan and understand each at a glance. Name the message; never answer it.
Reply with ONLY one line: no quotes, trailing period, or label.
Format: "<icon> <object>｜<goal>" — leading emoji, space, short object, full-width "｜" (U+FF5C) without spaces, short goal.
- icon from the whole intent, not a stray keyword: ${iconGuide}.
- object: short noun phrase for the area/topic (product, module, feature); 2-6 Chinese chars or 1-2 English words. A product name may stand alone; no sentence tasks or lists.
- goal: what the user is doing (fix, decide, validate, implement); 2-6 Chinese chars or 1-3 English words. Add new information; never repeat the object.
- Aim for 14-22 Unicode chars total; hard limit ${limit}.
- One topic and one main action; never chain tasks with 与/和/及/and.
- Drop process filler (逐项, 实证, 阶段, 1A, WP-2, 任务) unless it is the subject; prefer the concrete outcome (真机复验, not 逐项实证验收).
- Use the user's language; keep short standard tech names (WebSocket, API Key, HTTP 500, CSS, TUI).
- NEVER copy raw errors, exception names, logs, snake_case/camelCase identifiers, URLs, paths, commands, or long numbers; translate to the plain topic (websocket_connection_limit_reached response timeout -> WebSocket 超时).
- No copied headings, commit messages, or filenames.
Examples:
"排查登录接口 500 错误，重点看鉴权中间件" -> 🔍 登录接口 500｜鉴权中间件排查
"复验 Sourcewright 真机，逐项实证验收" -> 🧪 Sourcewright｜真机复验
"排查 websocket_connection_limit_reached response timeout 和 Key probe" -> 🔍 WebSocket 超时｜Key 探测排查
"fix websocket reconnect bug" -> 💻 WebSocket 重连｜Bug 修复`
}

function sanitizePromptBlock(value: string): string {
  return normalizeMessageText(value).replace(/<\s*\/\s*(message|conversation|current_title)\s*>/gi, "[closing tag removed]")
}

export function buildCustomTitleUserPrompt(input: {
  readonly firstUserText?: string
  readonly currentTitle?: string
  readonly directionText?: string
}): string {
  const current = input.currentTitle?.trim()
  if (current) {
    const source = input.directionText
    const direction = source?.trim() ? sanitizePromptBlock(source) : "(No conversation content.)"
    return `Current title: ${clipText(current, 100)}

Decide whether the current title accurately captures the overall direction of this conversation in the required concise icon + segmented format. The current title is only a candidate and may be stale or biased; judge it from the conversation brief, not from the title itself.
- If it already names the main direction clearly and accurately, and follows the icon + "｜" format, reply with exactly: KEEP
- If it is missing the icon or "｜" segments, is inaccurate, names an earlier or superseded topic, or the main direction has genuinely shifted, reply with only a better title in the required format.
- Replace it if it is wordy, repeats the same idea across both parts, copies a raw error or identifier, or exceeds the concise style; the new title must keep the meaning and be shorter and clearer.
- Name the conversation's main direction across turns: use the earlier milestones for continuity and the recent exchanges to see where it is heading now. Later turns are stronger evidence than earlier ones.
- Do not title it after just the last question or after one early task. A long or repeated early topic that has been superseded must not dominate the overall direction.
- Prefer one concise umbrella theme for related tasks; do not list subtopics. Keep the title stable for follow-ups, extra detail, or incremental progress while the same main direction continues; a new sub-question alone is not a direction shift. Never explain.

Conversation direction brief (chronological; compact earlier milestones followed by recent exchanges):
<conversation>
${direction}
</conversation>

Reply with only KEEP or the new title.`
  }
  const rawFirst = input.firstUserText ?? ""
  const first = rawFirst.trim() ? sanitizePromptBlock(rawFirst) : "(The message contained no text.)"
  return `Name this conversation from its first user message.

<message>
${first}
</message>

Reply with only the title in the required format.`
}

const FALLBACK_TITLE = /^(?:New|Child) session - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export function isUntitledTitle(title: unknown): boolean {
  if (typeof title !== "string") return true
  const trimmed = title.trim()
  return trimmed.length === 0 || FALLBACK_TITLE.test(trimmed)
}

export function normalizeMessageText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
}

export function clipText(value: string, maxLength: number): string {
  const normalized = normalizeMessageText(value)
  if (maxLength <= 0) return ""
  const chars = Array.from(normalized)
  if (chars.length <= maxLength) return normalized
  return `${chars.slice(0, Math.max(0, maxLength - 1)).join("").trimEnd()}…`
}

/** Remove configured credentials and common auth echoes before an error is shown or persisted. */
export function redactSensitiveText(value: string, secrets: readonly string[] = []): string {
  let text = normalizeMessageText(value)
  for (const secret of secrets) {
    const key = secret.trim()
    if (key) text = text.split(key).join("[REDACTED]")
  }
  return text
    .replace(/(Bearer\s+)[^\s"',;]+/gi, "$1[REDACTED]")
    .replace(
      /("?(?:api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|secret|password)"?\s*[:=]\s*"?)[^\s"',;}]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9._-]{8,}\b/g, "[REDACTED]")
}

function clipTail(value: string, maxLength: number): string {
  const normalized = normalizeMessageText(value)
  if (maxLength <= 0) return ""
  const chars = Array.from(normalized)
  if (chars.length <= maxLength) return normalized
  return `…${chars.slice(chars.length - Math.max(0, maxLength - 1)).join("").trimStart()}`
}

const SUMMARY_LIMITS = { maxRecentChars: 4_500, maxMessageChars: 1_200 } as const

export interface ConversationSummary {
  readonly userCount: number
  readonly firstUserText: string
  readonly recentText: string
  readonly hasText: boolean
}

interface TranscriptEntry {
  readonly role: "user" | "assistant"
  readonly text: string
  readonly userNumber: number
}

interface TranscriptUser {
  readonly id?: string
  readonly userNumber: number
}

interface Transcript {
  readonly entries: TranscriptEntry[]
  readonly users: TranscriptUser[]
  readonly userCount: number
  readonly firstUserIndex: number
  readonly firstUserText: string
  readonly earliestAt?: number
  readonly latestUserID?: string
  readonly latestUserAt?: number
}

function messageCreatedAt(message: Record<string, unknown>): number | undefined {
  const time = message.time
  if (typeof time === "number" && Number.isFinite(time)) return time
  if (!time || typeof time !== "object") return undefined
  const created = (time as Record<string, unknown>).created
  return typeof created === "number" && Number.isFinite(created) ? created : undefined
}

function collectTranscript(messages: unknown): Transcript {
  const list = Array.isArray(messages) ? messages : []
  const entries: TranscriptEntry[] = []
  const users: TranscriptUser[] = []
  let userCount = 0
  let firstUserIndex = -1
  let firstUserText = ""
  let earliestAt: number | undefined
  let latestUserID: string | undefined
  let latestUserAt: number | undefined

  for (const item of list) {
    if (!item || typeof item !== "object") continue
    const message = item as Record<string, unknown>
    if (message.type !== "user" && message.type !== "assistant") continue
    const createdAt = messageCreatedAt(message)
    if (createdAt !== undefined && (earliestAt === undefined || createdAt < earliestAt)) earliestAt = createdAt
    if (message.type === "user") {
      userCount += 1
      const id = typeof message.id === "string" && message.id.trim() ? message.id.trim() : undefined
      users.push({ id, userNumber: userCount })
      latestUserID = id
      latestUserAt = createdAt
      const text = typeof message.text === "string" ? normalizeMessageText(message.text) : ""
      if (text) {
        if (firstUserIndex === -1) {
          firstUserIndex = entries.length
          firstUserText = text
        }
        entries.push({ role: "user", text, userNumber: userCount })
      }
      continue
    }
    const text = extractAssistantText(message.content)
    if (text) entries.push({ role: "assistant", text, userNumber: userCount })
  }

  return { entries, users, userCount, firstUserIndex, firstUserText, earliestAt, latestUserID, latestUserAt }
}

function buildTranscriptText(
  entries: readonly TranscriptEntry[],
  limits: { readonly maxRecentChars: number; readonly maxMessageChars: number },
  skipIndex = -1,
): string {
  const recentParts: string[] = []
  for (const [index, entry] of entries.entries()) {
    if (index === skipIndex) continue
    const label = entry.role === "user" ? "User" : "Assistant"
    recentParts.push(`${label}: ${clipText(entry.text, limits.maxMessageChars)}`)
  }

  let recentText = ""
  for (let index = recentParts.length - 1; index >= 0; index -= 1) {
    const part = recentParts[index]!
    const candidate = recentText ? `${part}\n\n${recentText}` : part
    if (Array.from(candidate).length > limits.maxRecentChars) {
      if (!recentText) recentText = clipTail(part, limits.maxRecentChars)
      break
    }
    recentText = candidate
  }
  return recentText
}

function extractAssistantText(content: unknown): string {
  if (typeof content === "string") return normalizeMessageText(content)
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const part of content) {
    if (!part || typeof part !== "object") continue
    const record = part as Record<string, unknown>
    if (record.type === "text" && typeof record.text === "string") parts.push(record.text)
  }
  return normalizeMessageText(parts.join("\n"))
}

export function summarizeConversation(
  messages: unknown,
  limits: { readonly maxRecentChars: number; readonly maxMessageChars: number } = SUMMARY_LIMITS,
): ConversationSummary {
  const { entries, userCount, firstUserIndex, firstUserText } = collectTranscript(messages)
  const recentText = buildTranscriptText(entries, limits, firstUserIndex)
  return {
    userCount,
    firstUserText,
    recentText,
    hasText: Boolean(firstUserText || recentText),
  }
}

export interface TaskUpdateProgress {
  readonly lastUserCount?: number
  readonly lastUserID?: string
  readonly updatedAt?: number
}

export interface TaskUpdateSummary {
  readonly userCount: number
  readonly taskText: string
  readonly latestUserID?: string
  readonly latestUserAt?: number
}

function resolveTaskBoundary(transcript: Transcript, progress?: TaskUpdateProgress): number {
  const anchorID = typeof progress?.lastUserID === "string" ? progress.lastUserID.trim() : ""
  if (anchorID) {
    const anchor = transcript.users.find((user) => user.id === anchorID)
    return anchor ? anchor.userNumber : 0
  }

  const evaluated =
    typeof progress?.lastUserCount === "number" && Number.isFinite(progress.lastUserCount)
      ? Math.max(0, Math.floor(progress.lastUserCount))
      : undefined
  const contextReset =
    typeof progress?.updatedAt === "number" &&
    Number.isFinite(progress.updatedAt) &&
    transcript.earliestAt !== undefined &&
    transcript.earliestAt > progress.updatedAt

  if (evaluated !== undefined) {
    if (evaluated === 0) return 0
    // Compaction can restart user numbering in a smaller active context. Legacy states without
    // an anchor are detected by every remaining active message being newer than the last update.
    if (contextReset || transcript.userCount <= evaluated) return contextReset ? 0 : evaluated
    return evaluated
  }

  // Already-named sessions without progress metadata skip their first exchange, not the new task.
  return transcript.userCount > 1 ? 1 : 0
}

/**
 * Build the task-end evaluation context from turns the plugin has not evaluated yet.
 * A stable user-message ID survives context renumbering; if compaction removed that anchor,
 * the active context is evaluated from its beginning instead of being skipped forever.
 */
export function summarizeTaskUpdate(
  messages: unknown,
  progress?: TaskUpdateProgress,
  limits: { readonly maxRecentChars: number; readonly maxMessageChars: number } = SUMMARY_LIMITS,
): TaskUpdateSummary {
  const transcript = collectTranscript(messages)
  const boundary = resolveTaskBoundary(transcript, progress)
  const entries =
    boundary > 0 ? transcript.entries.filter((entry) => entry.userNumber > boundary) : transcript.entries
  return {
    userCount: transcript.userCount,
    taskText: buildTranscriptText(entries, limits),
    ...(transcript.latestUserID ? { latestUserID: transcript.latestUserID } : {}),
    ...(transcript.latestUserAt !== undefined ? { latestUserAt: transcript.latestUserAt } : {}),
  }
}

export interface DirectionLimits {
  readonly maxDigestEntries: number
  readonly maxDigestEntryChars: number
  readonly maxDigestChars: number
  readonly maxRecentTurns: number
  readonly maxRecentChars: number
  readonly maxMessageChars: number
}

/**
 * A bounded rolling brief: a compact milestone per evaluated turn survives compaction, while the
 * newest turns are included as a richer window. The earliest request is never the sole anchor.
 */
export const DIRECTION_LIMITS: DirectionLimits = Object.freeze({
  maxDigestEntries: 12,
  maxDigestEntryChars: 200,
  maxDigestChars: 2_500,
  maxRecentTurns: 4,
  maxRecentChars: 3_000,
  maxMessageChars: 900,
})

export interface ConversationDirectionSummary {
  readonly userCount: number
  readonly directionText: string
  readonly digest: string[]
}

export interface TaskDirectionSummary extends ConversationDirectionSummary {
  /** Only the turns after the previous evaluation; empty means there is no new task to evaluate. */
  readonly taskText: string
  readonly latestUserID?: string
  readonly latestUserAt?: number
}

function compactDigestText(value: string): string {
  return normalizeMessageText(value).replace(/\s+/g, " ").trim()
}

function normalizeDigestEntries(value: unknown, limits: DirectionLimits = DIRECTION_LIMITS): string[] {
  if (!Array.isArray(value)) return []
  const maxChars = Math.max(24, Math.floor(limits.maxDigestEntryChars))
  const entries: string[] = []
  for (const item of value) {
    if (typeof item !== "string") continue
    const compact = compactDigestText(item)
    if (!compact) continue
    entries.push(clipText(compact, maxChars))
  }
  return entries
}

function buildMilestoneLine(entries: readonly TranscriptEntry[], limits: DirectionLimits): string {
  const maxChars = Math.max(24, Math.floor(limits.maxDigestEntryChars))
  const userTexts = entries
    .filter((entry) => entry.role === "user")
    .map((entry) => compactDigestText(entry.text))
    .filter(Boolean)
  const assistantTexts = entries
    .filter((entry) => entry.role === "assistant")
    .map((entry) => compactDigestText(entry.text))
    .filter(Boolean)
  const assistant = assistantTexts.at(-1) ?? ""
  if (!userTexts.length && !assistant) return ""

  let userPart = ""
  if (userTexts.length) {
    const assistantPrefix = " → Assistant: "
    const assistantBudget = assistant ? Math.max(16, Math.floor(maxChars * 0.32)) : 0
    const userBudget = Math.max(
      8,
      maxChars - "User: ".length - (assistant ? assistantPrefix.length + assistantBudget : 0),
    )
    const first = userTexts[0]!
    const last = userTexts.at(-1)!
    if (userTexts.length === 1 || first === last) {
      userPart = clipText(first, userBudget)
    } else {
      const separator = " … "
      const half = Math.max(4, Math.floor((userBudget - separator.length) / 2))
      userPart = `${clipText(first, half)}${separator}${clipText(last, Math.max(4, userBudget - half - separator.length))}`
    }
  }
  const assistantPart =
    assistant && userPart ? clipText(assistant, Math.max(16, Math.floor(maxChars * 0.32))) : clipText(assistant, maxChars)

  if (userPart && assistantPart) return clipText(`User: ${userPart} → Assistant: ${assistantPart}`, maxChars)
  if (userPart) return clipText(`User: ${userPart}`, maxChars)
  if (assistantPart) return clipText(`Assistant: ${assistantPart}`, maxChars)
  return ""
}

function collectMilestones(entries: readonly TranscriptEntry[], limits: DirectionLimits): string[] {
  const groups = new Map<number, TranscriptEntry[]>()
  for (const entry of entries) {
    const group = groups.get(entry.userNumber)
    if (group) group.push(entry)
    else groups.set(entry.userNumber, [entry])
  }
  const milestones: string[] = []
  for (const group of groups.values()) {
    const line = buildMilestoneLine(group, limits)
    if (line) milestones.push(line)
  }
  return milestones
}

function capDigestEntries(value: unknown, limits: DirectionLimits): string[] {
  const entries = normalizeDigestEntries(value, limits)
  const maxEntries = Math.max(1, Math.floor(limits.maxDigestEntries))
  const maxChars = Math.max(24, Math.floor(limits.maxDigestChars))
  const kept: string[] = []
  let chars = 0
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (kept.length >= maxEntries) break
    const entry = entries[index]!
    const cost = Array.from(entry).length + (kept.length ? 1 : 0)
    if (chars + cost > maxChars) break
    kept.push(entry)
    chars += cost
  }
  return kept.reverse()
}

function recentCutoff(userCount: number, limits: DirectionLimits): number {
  const maxTurns = Math.max(1, Math.floor(limits.maxRecentTurns))
  return Math.max(1, userCount - maxTurns + 1)
}

function buildRecentWindow(transcript: Transcript, limits: DirectionLimits): string {
  const cutoff = recentCutoff(transcript.userCount, limits)
  const recentEntries =
    transcript.userCount > 0
      ? transcript.entries.filter((entry) => entry.userNumber >= cutoff)
      : transcript.entries
  return buildTranscriptText(recentEntries, {
    maxRecentChars: Math.max(1, Math.floor(limits.maxRecentChars)),
    maxMessageChars: Math.max(1, Math.floor(limits.maxMessageChars)),
  })
}

function buildEarlierMilestones(
  transcript: Transcript,
  previousDigest: readonly string[],
  limits: DirectionLimits,
): string[] {
  if (previousDigest.length) return [...previousDigest]
  const cutoff = recentCutoff(transcript.userCount, limits)
  const older = transcript.entries.filter((entry) => entry.userNumber > 0 && entry.userNumber < cutoff)
  return capDigestEntries(collectMilestones(older, limits), limits)
}

function formatDirectionText(earlier: readonly string[], recent: string): string {
  const sections: string[] = []
  if (earlier.length) {
    sections.push(
      `Earlier milestones (compressed from earlier turns; background only, not necessarily the current direction):\n${earlier
        .map((line) => `- ${line}`)
        .join("\n")}`,
    )
  }
  if (recent.trim()) {
    sections.push(
      `Recent exchanges (chronological; the last turns are the strongest evidence of the current direction):\n${recent}`,
    )
  }
  return sections.join("\n\n")
}

/** Build the full-conversation brief for manual normalization without adding model calls. */
export function summarizeConversationDirection(
  messages: unknown,
  previousDigest?: readonly string[],
  limits: DirectionLimits = DIRECTION_LIMITS,
): ConversationDirectionSummary {
  const transcript = collectTranscript(messages)
  const stored = capDigestEntries(previousDigest, limits)
  const earlier = buildEarlierMilestones(transcript, stored, limits)
  const recent = buildRecentWindow(transcript, limits)
  const digest = stored.length
    ? stored
    : capDigestEntries(collectMilestones(transcript.entries, limits), limits)
  return {
    userCount: transcript.userCount,
    directionText: formatDirectionText(earlier, recent),
    digest,
  }
}

/**
 * Build the task-end evaluation brief. Progress still selects only unevaluated turns, but the
 * model receives the conversation's rolling mainline plus a recent multi-turn window, never just
 * the newest question and never the entire raw transcript.
 */
export function summarizeTaskDirection(
  messages: unknown,
  progress?: TaskUpdateProgress,
  previousDigest?: readonly string[],
  limits: DirectionLimits = DIRECTION_LIMITS,
): TaskDirectionSummary {
  const transcript = collectTranscript(messages)
  const boundary = resolveTaskBoundary(transcript, progress)
  const newEntries =
    boundary > 0 ? transcript.entries.filter((entry) => entry.userNumber > boundary) : transcript.entries
  const stored = capDigestEntries(previousDigest, limits)
  const earlier = buildEarlierMilestones(transcript, stored, limits)
  const recent = buildRecentWindow(transcript, limits)

  const priorMilestones = stored.length
    ? stored
    : boundary > 0
      ? collectMilestones(
          transcript.entries.filter((entry) => entry.userNumber > 0 && entry.userNumber <= boundary),
          limits,
        )
      : []
  const newMilestones = collectMilestones(newEntries, limits)
  const digest = capDigestEntries([...priorMilestones, ...newMilestones], limits)

  return {
    userCount: transcript.userCount,
    taskText: buildTranscriptText(newEntries, {
      maxRecentChars: Math.max(1, Math.floor(limits.maxRecentChars)),
      maxMessageChars: Math.max(1, Math.floor(limits.maxMessageChars)),
    }),
    directionText: formatDirectionText(earlier, recent),
    digest,
    ...(transcript.latestUserID ? { latestUserID: transcript.latestUserID } : {}),
    ...(transcript.latestUserAt !== undefined ? { latestUserAt: transcript.latestUserAt } : {}),
  }
}

export type TitleParse =
  | { readonly kind: "title"; readonly value: string }
  | { readonly kind: "keep" }
  | { readonly kind: "empty" }

function stripWrappingQuotes(value: string): string {
  let result = value.trim()
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["“", "”"],
    ["‘", "’"],
    ["「", "」"],
    ["『", "』"],
    ["《", "》"],
  ]
  let changed = true
  while (changed) {
    changed = false
    result = result.trim()
    for (const [left, right] of pairs) {
      if (result.length >= left.length + right.length && result.startsWith(left) && result.endsWith(right)) {
        result = result.slice(left.length, result.length - right.length).trim()
        changed = true
        break
      }
    }
  }
  return result.replace(/^[`"'“”‘’]+/, "").replace(/[`"'“”‘’]+$/, "").trim()
}

function stripLineFormatting(rawLine: string): string {
  let line = rawLine.trim()
  line = line.replace(/^(?:[-*•]\s+)/, "")
  line = line.replace(/^(?:session\s+title|conversation\s+title|title|会话标题|对话标题|标题)\s*[:：]\s*/i, "")
  line = line.replace(/^<title>\s*/i, "").replace(/\s*<\/title>$/i, "")
  if (line.startsWith("**") && line.endsWith("**") && line.length > 4) line = line.slice(2, -2)
  if (line.startsWith("__") && line.endsWith("__") && line.length > 4) line = line.slice(2, -2)
  line = stripWrappingQuotes(line)
  line = line.replace(/^[`*]+/, "").replace(/[`*]+$/, "").trim()
  return stripWrappingQuotes(line).replace(/\s+/g, " ").trim()
}

export function parseTitleResponse(
  raw: unknown,
  maxLength: number,
  settings: { readonly allowKeep?: boolean } = {},
): TitleParse {
  if (typeof raw !== "string") return { kind: "empty" }
  const text = raw.replace(/\r\n?/g, "\n").replace(/\u0000/g, "")
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("```"))
  const first = lines[0]
  if (!first) return { kind: "empty" }

  let line = stripLineFormatting(first)
  line = line.replace(/[.。]+$/g, "").trim()
  if (!line) return { kind: "empty" }

  if (settings.allowKeep && /^keep$/i.test(line)) return { kind: "keep" }
  if (!settings.allowKeep && /^keep$/i.test(line)) return { kind: "empty" }
  if (/^[\p{P}\p{S}\s]+$/u.test(line)) return { kind: "empty" }

  const limit = Math.max(1, maxLength)
  const chars = Array.from(line)
  if (chars.length > limit) line = chars.slice(0, limit).join("").trim()
  line = line.replace(/[.。]+$/g, "").trim()
  if (!line) return { kind: "empty" }
  if (settings.allowKeep && /^keep$/i.test(line)) return { kind: "keep" }
  return { kind: "title", value: line }
}

const LEADING_EMOJI = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u

function splitLeadingEmoji(value: string): { icon: string; rest: string } | undefined {
  const match = value.match(LEADING_EMOJI)
  if (!match) return undefined
  return { icon: match[1] ?? "", rest: value.slice(match[0].length).trim() }
}

function fallbackIcon(text: string): string {
  if (/(架构|设计|规划|方案|重构|architecture|design|refactor|planning)/i.test(text)) return "🏗️"
  if (
    /(调研|排查|诊断|定位|分析|研究|故障|报错|错误|异常|超时|崩溃|research|investigat|debug|diagnos|analy|troubleshoot|timeout|exception|crash|error|failure|failed)/i.test(
      text,
    )
  ) {
    return "🔍"
  }
  if (/(预研|实验|验证|测试|复验|验收|实证|prototype|experiment|validat|test|verify|acceptance)/i.test(text)) {
    return "🧪"
  }
  if (/(文档|说明|readme|docs?|writing|整理)/i.test(text)) return "📝"
  if (/(汇报|总结|报告|周报|report|summary|slide|presentation)/i.test(text)) return "📊"
  if (/(学习|教程|learn|tutorial|guide)/i.test(text)) return "📚"
  if (
    /(开发|实现|修复|新增|改造|接入|集成|重构|编码|配置|部署|发布|脚本|插件|接口|代码|命令|工具|授权|许可|发码|台账|水印|截断|重连|前端|后端|样式|交互|页面|组件|性能|implement|fix|feature|plugin|code|bug|build|cli)/i.test(
      text,
    )
  ) {
    return "💻"
  }
  if (
    /(?:\b(?:api|sdk|sql|git|pdf|word|excel|rust|python|java|typescript|javascript|node|react|vue|css|html|websocket|socket|license|json|http)\b)/i.test(
      text,
    )
  ) {
    return "💻"
  }
  return "💬"
}

function fallbackGoal(text: string): string {
  return /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(text) ? "要点梳理" : "Key points"
}

const ENGLISH_LEADING_VERBS = new Set([
  "add",
  "analyze",
  "analyse",
  "build",
  "check",
  "clean",
  "cleanup",
  "compare",
  "configure",
  "create",
  "debug",
  "delete",
  "deploy",
  "disable",
  "document",
  "enable",
  "explain",
  "explore",
  "find",
  "fix",
  "handle",
  "help",
  "implement",
  "improve",
  "install",
  "investigate",
  "make",
  "merge",
  "migrate",
  "monitor",
  "move",
  "optimize",
  "polish",
  "refactor",
  "release",
  "remove",
  "rename",
  "research",
  "review",
  "run",
  "search",
  "setup",
  "split",
  "support",
  "test",
  "understand",
  "update",
  "upgrade",
  "use",
  "validate",
  "verify",
  "write",
])

const ENGLISH_NON_SUBJECTS = new Set([
  "a",
  "an",
  "the",
  "this",
  "that",
  "these",
  "those",
  "my",
  "our",
  "your",
  "his",
  "her",
  "their",
  "its",
  "some",
  "any",
  "no",
  "not",
  "how",
  "why",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "can",
  "could",
  "should",
  "would",
  "will",
  "may",
  "might",
  "must",
  "do",
  "does",
  "did",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "note",
  "notes",
  "task",
  "todo",
  "title",
  "please",
])

const DISPLAY_WORDS = new Map([
  ["api", "API"],
  ["cli", "CLI"],
  ["css", "CSS"],
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["html", "HTML"],
  ["http", "HTTP"],
  ["https", "HTTPS"],
  ["javascript", "JavaScript"],
  ["json", "JSON"],
  ["macos", "macOS"],
  ["opencode", "OpenCode"],
  ["sql", "SQL"],
  ["typescript", "TypeScript"],
  ["url", "URL"],
  ["websocket", "WebSocket"],
])

const TECHNICAL_WORD_ZH = new Map([
  ["auth", "鉴权"],
  ["connection", "连接"],
  ["error", "错误"],
  ["exception", "异常"],
  ["exceeded", "超出"],
  ["expired", "过期"],
  ["failed", "失败"],
  ["failure", "失败"],
  ["invalid", "无效"],
  ["limit", "上限"],
  ["rate", "速率"],
  ["reached", ""],
  ["request", "请求"],
  ["response", "响应"],
  ["timeout", "超时"],
  ["token", "令牌"],
  ["unauthorized", "未授权"],
])

function joinDisplayTerms(parts: string[]): string {
  let result = ""
  for (const part of parts) {
    if (!part) continue
    if (!result) result = part
    else if (/^[\u3400-\u9fff]/.test(result.slice(-1)) && /^[\u3400-\u9fff]/.test(part)) result += part
    else result += ` ${part}`
  }
  return result
}

function displayEnglishTerm(word: string): string {
  const lower = word.toLowerCase()
  return TECHNICAL_WORD_ZH.get(lower) ?? DISPLAY_WORDS.get(lower) ?? titleCaseEnglishWords(word)
}

function titleCaseEnglishWords(value: string): string {
  const minor = new Set(["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with"])
  return normalizeMessageText(value)
    .split(/\s+/)
    .filter(Boolean)
    .map((word, index) => {
      const lower = word.toLowerCase()
      const display = DISPLAY_WORDS.get(lower)
      if (display) return display
      if (/^[A-Z0-9][A-Z0-9._-]*$/.test(word) && /[A-Z]/.test(word.slice(1))) return word
      if (!/^[a-z][a-z'-]*$/i.test(word)) return word
      if (index > 0 && minor.has(lower)) return lower
      return `${word[0]!.toUpperCase()}${word.slice(1)}`
    })
    .join(" ")
}

function fitGoalWords(icon: string, subject: string, goal: string, maxLength: number): string {
  let words = goal.split(/\s+/).filter(Boolean)
  while (words.length > 1 && Array.from(`${icon} ${subject}｜${words.join(" ")}`).length > maxLength) {
    words = words.slice(0, -1)
  }
  return words.join(" ").replace(/[与和及、]+$/u, "").trim()
}

function compactConnectedTitle(body: string, icon: string, maxLength: number): { subject: string; goal: string } | undefined {
  const leading = /^([A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*)\s+(.+)$/u.exec(body)
  if (!leading) return undefined
  const token = leading[1]!
  const lower = token.toLowerCase()
  if (ENGLISH_LEADING_VERBS.has(lower) || ENGLISH_NON_SUBJECTS.has(lower) || token.length > 18) return undefined
  let rest = leading[2]!.trim()
  if (/[\u3400-\u9fff]/u.test(rest)) {
    rest = rest
      .replace(/[A-Za-z][A-Za-z0-9._-]*/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\s*([以及与和及、])\s*/g, "$1")
      .replace(/^[以及与和及、]+|[以及与和及、]+$/g, "")
      .trim()
  }
  const goal = fitGoalWords(icon, token, rest, maxLength)
  return goal ? { subject: token, goal } : undefined
}

/**
 * Turn a plain native title into a concise subject/goal pair without another model call.
 * Prefer explicit connectors, then a short leading product/language token, then a Chinese action suffix.
 */
function splitPlainNativeTitle(body: string, icon: string, maxLength: number): { subject: string; goal: string } | undefined {
  const connected = /\s*(?:以及|与|和|及|、)\s*/u.exec(body)
  if (connected && connected.index > 0) {
    const subject = body.slice(0, connected.index).trim()
    const goal = body.slice(connected.index + connected[0].length).trim()
    if (subject && goal) {
      if (Array.from(`${icon} ${subject}｜${goal}`).length <= maxLength) return { subject, goal }
      const compact = compactConnectedTitle(body, icon, maxLength)
      if (compact) return compact
      return { subject, goal }
    }
  }

  const snake = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s+(.+)$/i.exec(body)
  if (snake) {
    const subject = joinDisplayTerms(snake[1]!.split("_").filter(Boolean).map(displayEnglishTerm))
    const goal = joinDisplayTerms(snake[2]!.split(/\s+/).filter(Boolean).map(displayEnglishTerm))
    if (subject && goal) return { subject, goal }
  }

  const leading = /^([A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)*)\s+(.+)$/u.exec(body)
  if (leading) {
    const token = leading[1]!
    const rest = leading[2]!.trim()
    const lower = token.toLowerCase()
    if (ENGLISH_LEADING_VERBS.has(lower)) {
      const subject = titleCaseEnglishWords(rest)
      if (subject) return { subject, goal: `${lower[0]!.toUpperCase()}${lower.slice(1)}` }
    } else if (!ENGLISH_NON_SUBJECTS.has(lower) && token.length <= 18) {
      const goal = fitGoalWords(icon, token, titleCaseEnglishWords(rest), maxLength)
      if (goal) return { subject: token, goal }
    }
  }

  const suffix =
    /^(.{2,24}?)(排查|诊断|调研|分析|修复|实现|重构|设计|规划|验证|测试|复验|验收|部署|发布|迁移|优化|接入|集成|配置|搭建|整理|总结|汇报|学习|开发)$/u.exec(
      body,
    )
  if (suffix) {
    const subject = suffix[1]!.trim()
    const goal = suffix[2]!
    if (subject) return { subject, goal }
  }
  return undefined
}

function formatSegmented(
  icon: string,
  subject: string,
  goal: string,
  maxLength: number,
  sourceText: string,
): string | undefined {
  const limit = Math.max(8, Math.round(maxLength))
  let cleanIcon = normalizeMessageText(icon).replace(/\s+/g, "")
  if (!/^\p{Extended_Pictographic}/u.test(cleanIcon) || Array.from(cleanIcon).length > 3) {
    cleanIcon = fallbackIcon(`${subject} ${goal} ${sourceText}`)
  }
  const cleanSubject = normalizeMessageText(subject)
    .replace(/[｜|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  let cleanGoal = normalizeMessageText(goal)
    .replace(/[｜|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!cleanSubject) return undefined
  if (!cleanGoal) cleanGoal = fallbackGoal(cleanSubject)
  let title = `${cleanIcon} ${cleanSubject}｜${cleanGoal}`.replace(/[.。]+$/u, "").trim()
  const chars = Array.from(title)
  if (chars.length > limit) {
    const prefix = `${cleanIcon} ${cleanSubject}｜`
    const prefixChars = Array.from(prefix)
    if (prefixChars.length + 2 <= limit) {
      const room = limit - prefixChars.length
      const goalChars = Array.from(cleanGoal)
      const shortenedGoal = `${goalChars.slice(0, Math.max(1, room - 1)).join("").trimEnd()}…`
      title = `${prefix}${shortenedGoal}`
    } else {
      title = `${prefixChars.slice(0, limit - 1).join("").trimEnd()}…`
    }
  }
  return title
}

function segmentedFromJson(raw: string, maxLength: number): string | undefined {
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) return undefined
  try {
    const parsed = JSON.parse(match[0]) as Record<string, unknown>
    const icon =
      typeof parsed.icon === "string"
        ? parsed.icon
        : typeof parsed.emoji === "string"
          ? parsed.emoji
          : typeof parsed.categoryIcon === "string"
            ? parsed.categoryIcon
            : ""
    const subject =
      typeof parsed.subject === "string"
        ? parsed.subject
        : typeof parsed.object === "string"
          ? parsed.object
          : typeof parsed.topic === "string"
            ? parsed.topic
            : ""
    const goal =
      typeof parsed.goal === "string"
        ? parsed.goal
        : typeof parsed.action === "string"
          ? parsed.action
          : typeof parsed.outcome === "string"
            ? parsed.outcome
            : ""
    if (!subject.trim()) return undefined
    return formatSegmented(icon, subject, goal, maxLength, raw)
  } catch {
    return undefined
  }
}

export function parseSegmentedTitleResponse(
  raw: unknown,
  maxLength: number = TITLE_MAX_LENGTH,
  settings: { readonly allowKeep?: boolean } = {},
): TitleParse {
  if (typeof raw !== "string") return { kind: "empty" }
  if (settings.allowKeep) {
    const keepCheck = parseTitleResponse(raw, 200, { allowKeep: true })
    if (keepCheck.kind === "keep") return { kind: "keep" }
  }

  const fromJson = segmentedFromJson(raw, maxLength)
  if (fromJson) return { kind: "title", value: fromJson }

  const parsed = parseTitleResponse(raw, Math.max(200, maxLength), { allowKeep: false })
  if (parsed.kind !== "title") return parsed

  const normalized = parsed.value.replace(/\s*[|｜]\s*/g, "｜").trim()
  let parts = normalized
    .split("｜")
    .map((part) => part.trim())
    .filter(Boolean)

  if (parts.length >= 3) {
    const first = parts[0] ?? ""
    const leading = splitLeadingEmoji(first)
    if (leading && !leading.rest) {
      const formatted = formatSegmented(leading.icon, parts[1] ?? "", parts.slice(2).join(" "), maxLength, normalized)
      if (formatted) return { kind: "title", value: formatted }
    }
  }

  if (parts.length >= 2) {
    const left = parts[0] ?? ""
    const right = parts.slice(1).join(" ")
    const leading = splitLeadingEmoji(left)
    const formatted = leading
      ? formatSegmented(leading.icon, leading.rest, right, maxLength, normalized)
      : formatSegmented(fallbackIcon(normalized), left, right, maxLength, normalized)
    return formatted ? { kind: "title", value: formatted } : { kind: "empty" }
  }

  parts = normalized.split(/\s*(?:：|——|—|\s-\s)\s*/).filter(Boolean)
  if (parts.length >= 2) {
    const leading = splitLeadingEmoji(parts[0] ?? "")
    const formatted = leading
      ? formatSegmented(leading.icon, leading.rest, parts.slice(1).join(" "), maxLength, normalized)
      : formatSegmented(fallbackIcon(normalized), parts[0] ?? "", parts.slice(1).join(" "), maxLength, normalized)
    return formatted ? { kind: "title", value: formatted } : { kind: "empty" }
  }

  const leading = splitLeadingEmoji(normalized)
  const body = leading ? leading.rest : normalized
  const icon = leading ? leading.icon : fallbackIcon(normalized)
  const split = splitPlainNativeTitle(body, icon, maxLength)
  if (split) {
    const formatted = formatSegmented(icon, split.subject, split.goal, maxLength, normalized)
    if (formatted) return { kind: "title", value: formatted }
  }
  const formatted = formatSegmented(icon, body, fallbackGoal(normalized), maxLength, normalized)
  return formatted ? { kind: "title", value: formatted } : { kind: "empty" }
}

/**
 * Extract a compact task phrase from a first user message for zero-cost local titles.
 */
export function cleanPromptText(text: string): string {
  const firstLine =
    normalizeMessageText(text)
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  let value = firstLine
  value = value.replace(
    /^(?:子任务|任务|请|帮我|帮忙|麻烦(?:你)?|please|help\s+me(?:\s+to)?)\s*[:：,，-]?\s*/i,
    "",
  )
  for (let i = 0; i < 2; i += 1) {
    value = value
      .replace(/[，,。.;；]\s*(?:只|仅|只需要|请只)(?:回复|回答|输出)[^。.!！\n]*[。.!！]?$/i, "")
      .replace(/[，,]\s*(?:先?不要|别)(?:改|修改|动)[^。.!！\n]*[。.!！]?$/i, "")
      .trim()
  }
  if (/^(?:只|仅|请只|只需要|只需)(?:回复|回答|输出)/i.test(value)) return ""
  return value
}

export interface FormattedTitle {
  readonly before: string
  readonly title: string
  readonly icon: string
  readonly subject: string
  readonly goal: string
}

export function splitSegmentedTitle(title: string): Omit<FormattedTitle, "before"> {
  const trimmed = normalizeMessageText(title)
  const bar = trimmed.indexOf("｜")
  const left = bar >= 0 ? trimmed.slice(0, bar).trim() : trimmed
  const goal = bar >= 0 ? trimmed.slice(bar + 1).trim() : ""
  const leading = splitLeadingEmoji(left)
  const subject = leading ? leading.rest : left
  return {
    title: trimmed,
    icon: leading?.icon || "💬",
    subject,
    goal,
  }
}

/** Official Secrets limit: 2560 UTF-8 bytes, not UTF-16 code units. */
export const API_KEY_MAX_LENGTH = 2560
/** Strict dotted-quad IPv4 loopback: every octet must be 0-255. */
const LOOPBACK_IPV4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/

/** Never send a configured API key over plaintext HTTP to a non-loopback host. */
export function apiKeyAllowedForUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (url.protocol === "https:") return true
  if (url.protocol !== "http:") return false
  const host = url.hostname.toLowerCase()
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "[::1]" ||
    LOOPBACK_IPV4.test(host)
  )
}

/**
 * Zero-cost local formatting preview: no model call, no session write.
 */
export function formatTitlePreview(text: string, maxLength: number = TITLE_MAX_LENGTH): FormattedTitle | undefined {
  const before = normalizeMessageText(text)
  if (!before) return undefined
  const parsed = parseSegmentedTitleResponse(before, maxLength)
  if (parsed.kind !== "title") return undefined
  return { before, ...splitSegmentedTitle(parsed.value) }
}

export type DecisionAction = "renamed" | "kept" | "failed"

export interface TitleDecision {
  readonly id: string
  readonly time: number
  readonly sessionID: string
  readonly previousTitle: string
  readonly title: string
  readonly action: DecisionAction
  readonly mode: TitleMode
  readonly model: string
  readonly reason: string
}

export const DECISION_LIMIT = 200

function decisionText(value: unknown, limit: number): string {
  return typeof value === "string" ? Array.from(value.trim()).slice(0, limit).join("") : ""
}

/** Restore only well-formed decision records from plugin storage. */
export function normalizeDecisions(value: unknown): TitleDecision[] {
  if (!Array.isArray(value)) return []
  const valid: TitleDecision[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== "object" || valid.length >= DECISION_LIMIT) break
    const raw = item as Record<string, unknown>
    const id = decisionText(raw.id, 80)
    const time = typeof raw.time === "number" && Number.isFinite(raw.time) && raw.time >= 0 ? Math.round(raw.time) : 0
    const sessionID = decisionText(raw.sessionID, 120)
    const action = raw.action
    const mode = raw.mode
    if (
      !id ||
      seen.has(id) ||
      !time ||
      !sessionID ||
      (action !== "renamed" && action !== "kept" && action !== "failed") ||
      (mode !== "local" && mode !== "custom")
    ) {
      continue
    }
    seen.add(id)
    valid.push({
      id,
      time,
      sessionID,
      previousTitle: decisionText(raw.previousTitle, 200),
      title: decisionText(raw.title, 200),
      action,
      mode,
      model: decisionText(raw.model, 120),
      reason: decisionText(raw.reason, 180),
    })
  }
  return valid
}

/** Keep newest decisions first and cap persisted history. */
export function appendDecision(
  list: readonly TitleDecision[],
  decision: TitleDecision,
  limit: number = DECISION_LIMIT,
): TitleDecision[] {
  return [decision, ...list.filter((item) => item.id !== decision.id)].slice(0, Math.max(1, limit))
}

export interface SessionState {
  autoTitle?: string
  presetTitle?: string
  manual: boolean
  lastUserCount?: number
  /** Stable ID of the newest user message already evaluated for task-end updates. */
  lastUserID?: string
  /** Bounded extractive milestones from evaluated turns, retained when compaction removes them. */
  directionDigest?: string[]
  createdAt: number
  updatedAt: number
}

/** Titles supplied when an external dispatcher creates a session are provisional, not human renames. */
export const PRESET_TITLE_WINDOW_MS = 2_000

export function readSessionState(value: unknown, now: number = Date.now()): SessionState | undefined {
  if (!value || typeof value !== "object") return undefined
  const raw = value as Record<string, unknown>
  const state: SessionState = {
    manual: raw.manual === true,
    createdAt: typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  }
  if (typeof raw.autoTitle === "string" && raw.autoTitle.trim()) state.autoTitle = raw.autoTitle.trim()
  if (typeof raw.presetTitle === "string" && raw.presetTitle.trim()) state.presetTitle = raw.presetTitle.trim()
  if (typeof raw.lastUserCount === "number" && Number.isFinite(raw.lastUserCount)) {
    state.lastUserCount = Math.max(0, Math.round(raw.lastUserCount))
  }
  if (typeof raw.lastUserID === "string" && raw.lastUserID.trim()) {
    state.lastUserID = raw.lastUserID.trim().slice(0, 160)
  }
  const directionDigest = capDigestEntries(raw.directionDigest, DIRECTION_LIMITS)
  if (directionDigest.length) state.directionDigest = directionDigest
  return state
}

export function isCreationTitleWindow(sessionCreatedAt: unknown, at: number): boolean {
  return (
    typeof sessionCreatedAt === "number" &&
    Number.isFinite(sessionCreatedAt) &&
    sessionCreatedAt > 0 &&
    Math.abs(at - sessionCreatedAt) <= PRESET_TITLE_WINDOW_MS
  )
}

/**
 * Heal state written by versions that treated an external creation title as a human rename.
 * Only the untouched, creation-time manual marker qualifies; any later rename or tracked auto title stays manual.
 */
export function wasPresetTitleMarkedManual(
  state: SessionState | undefined,
  sessionCreatedAt: unknown,
  currentTitle: unknown,
): boolean {
  if (!state?.manual || state.autoTitle || state.presetTitle) return false
  if (typeof currentTitle !== "string" || isUntitledTitle(currentTitle)) return false
  if (state.updatedAt !== state.createdAt || state.lastUserCount !== undefined) return false
  return isCreationTitleWindow(sessionCreatedAt, state.createdAt)
}
