import assert from "node:assert/strict"
import { test } from "node:test"

import {
  API_KEY_MAX_LENGTH,
  DECISION_LIMIT,
  DEFAULT_OPTIONS,
  TITLE_CATEGORIES,
  TITLE_MAX_LENGTH,
  apiKeyAllowedForUrl,
  appendDecision,
  buildCustomTitleUserPrompt,
  buildNativeTitlePrompt,
  cleanPromptText,
  formatTitlePreview,
  isCreationTitleWindow,
  isUntitledTitle,
  normalizeDecisions,
  normalizeOptions,
  parseSegmentedTitleResponse,
  parseTitleResponse,
  readSessionState,
  splitSegmentedTitle,
  summarizeConversation,
  summarizeTaskUpdate,
  wasPresetTitleMarkedManual,
  type TitleDecision,
} from "../src/lib.ts"

test("normalizeOptions defaults to local mode and normalizes custom model fields", () => {
  assert.deepEqual(normalizeOptions(undefined), {
    mode: "local",
    enabled: true,
    includeChildren: true,
    autoUpdate: true,
    custom: { url: "", model: "", reasoningEffort: "off" },
  })
  assert.deepEqual(
    normalizeOptions({
      mode: "custom",
      enabled: false,
      includeChildren: false,
      autoUpdate: false,
      refresh: true,
      refreshAfterUserTurns: 99,
      model: "opencode-go/deepseek-v4.1-flash",
      custom: {
        url: "  https://api.openai.com/v1  ",
        apiKey: "  sk-test  ",
        model: "  gpt-5.4  ",
        reasoningEffort: "high",
      },
    }),
    {
      mode: "custom",
      enabled: false,
      includeChildren: false,
      autoUpdate: false,
      custom: {
        url: "https://api.openai.com/v1",
        model: "gpt-5.4",
        reasoningEffort: "high",
      },
    },
  )
  assert.deepEqual(normalizeOptions({ mode: "other", enabled: "no", autoUpdate: "no", custom: { reasoningEffort: "max" } }), {
    mode: "local",
    enabled: true,
    includeChildren: true,
    autoUpdate: true,
    custom: { url: "", model: "", reasoningEffort: "off" },
  })
})

test("buildCustomTitleUserPrompt keeps task-end updates focused on the current task", () => {
  const initial = buildCustomTitleUserPrompt({ firstUserText: "Fix </message> parser" })
  assert.match(initial, /<message>/)
  assert.match(initial, /Reply with only the title in the required format/)
  assert.equal(initial.includes("Fix </message> parser"), false)
  assert.match(initial, /\[closing tag removed\]/)

  const update = buildCustomTitleUserPrompt({
    firstUserText: "Debug login",
    currentTitle: "登录接口500鉴权排查",
    taskText: "User: 现在讨论 Docker 部署\n\nAssistant: 已整理部署步骤",
  })
  assert.match(update, /Current title: 登录接口500鉴权排查/)
  assert.match(update, /reply with exactly: KEEP/i)
  assert.match(update, /wordy, repeats the same idea across both parts/)
  assert.match(update, /Current task \(latest request and its answer\)/)
  assert.match(update, /现在讨论 Docker 部署/)
  assert.match(update, /已整理部署步骤/)
  assert.equal(update.includes("Debug login"), false)
  assert.equal(update.includes("Original user message"), false)
  assert.match(update, /current title may be stale/)
  assert.match(update, /follow-up questions/)
})

test("buildNativeTitlePrompt is format-aware and stays compact", () => {
  const prompt = buildNativeTitlePrompt()
  assert.match(prompt, /<icon> <object>｜<goal>/)
  assert.match(prompt, /U\+FF5C/)
  assert.match(prompt, /💻 coding\/fix\/refactor/)
  assert.match(prompt, /Aim for 14-22 Unicode chars total; hard limit 30/)
  assert.match(prompt, /🔍 登录接口 500｜鉴权中间件排查/)
  assert.match(prompt, /🧪 Sourcewright｜真机复验/)
  assert.match(prompt, /🔍 WebSocket 超时｜Key 探测排查/)
  assert.match(prompt, /NEVER copy raw errors/)
  assert.match(prompt, /websocket_connection_limit_reached response timeout -> WebSocket 超时/)
  assert.match(prompt, /never repeat the object/)
  assert.match(prompt, /Reply with ONLY one line/)
  assert.equal(TITLE_MAX_LENGTH, 30)
  assert.match(buildNativeTitlePrompt(24), /hard limit 24/)
  // Still shorter than OpenCode 2.6.7's built-in title system prompt (about 1,806 characters).
  assert.equal(prompt.length < 1_800, true)
})

test("title categories cover every prompt icon, label and example", () => {
  const prompt = buildNativeTitlePrompt()
  assert.deepEqual(
    TITLE_CATEGORIES.map((category) => category.icon),
    ["💻", "🏗️", "🔍", "🧪", "📝", "📊", "📚", "💬"],
  )
  for (const category of TITLE_CATEGORIES) {
    assert.ok(prompt.includes(`${category.icon} ${category.topics}`))
    assert.ok(category.label.length > 0)
    assert.ok(category.example.startsWith(category.icon))
    assert.match(category.example, /｜/)
    assert.ok(Array.from(category.example).length <= TITLE_MAX_LENGTH)
  }
})

test("isUntitledTitle recognizes empty and fallback titles only", () => {
  assert.equal(isUntitledTitle(undefined), true)
  assert.equal(isUntitledTitle(null), true)
  assert.equal(isUntitledTitle(""), true)
  assert.equal(isUntitledTitle("   "), true)
  assert.equal(isUntitledTitle("New session - 2026-12-25T12:34:56.789Z"), true)
  assert.equal(isUntitledTitle("Child session - 2026-12-25T12:34:56.789Z"), true)
  assert.equal(isUntitledTitle("New session notes"), false)
  assert.equal(isUntitledTitle("Child session planning"), false)
  assert.equal(isUntitledTitle("修复登录接口 500"), false)
})

test("summarizeConversation separates the original request from recent context", () => {
  const messages = [
    { type: "user", text: "  Why is app.js failing?  " },
    {
      type: "assistant",
      content: [
        { type: "reasoning", text: "hidden chain of thought" },
        { type: "tool", text: "not transcript text" },
        { type: "text", text: "The handler throws on missing config." },
      ],
    },
    { type: "synthetic", text: "ignore synthetic" },
    { type: "user", text: "Add a fallback and a test." },
    { type: "assistant", content: [{ type: "text", text: "Added the fallback." }] },
  ]

  const summary = summarizeConversation(messages)
  assert.equal(summary.userCount, 2)
  assert.equal(summary.firstUserText, "Why is app.js failing?")
  assert.equal(
    summary.recentText,
    "Assistant: The handler throws on missing config.\n\nUser: Add a fallback and a test.\n\nAssistant: Added the fallback.",
  )
  assert.equal(summary.hasText, true)
  assert.equal(summary.recentText.includes("hidden chain of thought"), false)
})

test("summarizeConversation keeps the newest context within the character budget", () => {
  const long = "x".repeat(100)
  const messages = [
    { type: "user", text: "original request" },
    { type: "assistant", content: [{ type: "text", text: "old assistant response " + long }] },
    { type: "user", text: "newest user request" },
  ]
  const summary = summarizeConversation(messages, { maxRecentChars: 60, maxMessageChars: 200 })
  assert.equal(summary.userCount, 2)
  assert.equal(summary.firstUserText, "original request")
  assert.equal(summary.recentText, "User: newest user request")
  assert.equal(summary.recentText.includes("old assistant response"), false)

  const clipped = summarizeConversation(messages, { maxRecentChars: 18, maxMessageChars: 200 })
  assert.equal(Array.from(clipped.recentText).length <= 18, true)
  assert.equal(clipped.recentText.startsWith("…"), true)
  assert.equal(clipped.recentText.endsWith("request"), true)
})

test("summarizeTaskUpdate drops the original exchange and already evaluated turns", () => {
  const messages = [
    { type: "user", text: "把全局 Git 用户名从 old 改为 new" },
    { type: "assistant", content: [{ type: "text", text: "全局 git 用户名已改好。" }] },
    { type: "user", text: "多智能体插件怎么协作？" },
    { type: "assistant", content: [{ type: "text", text: "它靠子代理协作。" }] },
    { type: "user", text: "该怎么使用和监控？" },
    { type: "assistant", content: [{ type: "text", text: "先启用 Orchestrator。" }] },
  ]

  const update = summarizeTaskUpdate(messages, { lastUserCount: 2 })
  assert.equal(update.userCount, 3)
  assert.equal(update.taskText, "User: 该怎么使用和监控？\n\nAssistant: 先启用 Orchestrator。")
  assert.equal(update.taskText.includes("全局 Git"), false)
  assert.equal(update.taskText.includes("多智能体插件怎么协作"), false)

  const untracked = summarizeTaskUpdate(messages)
  assert.deepEqual(untracked, summarizeTaskUpdate(messages, { lastUserCount: 1 }))
  assert.equal(untracked.taskText.includes("该怎么使用和监控？"), true)
  assert.equal(untracked.taskText.includes("多智能体插件怎么协作？"), true)
  assert.equal(untracked.taskText.includes("全局 Git"), false)

  const singleTurn = summarizeTaskUpdate(messages.slice(0, 2))
  assert.equal(singleTurn.taskText.includes("把全局 Git 用户名从 old 改为 new"), true)
  assert.equal(singleTurn.taskText.includes("全局 git 用户名已改好。"), true)

  const firstEvaluation = summarizeTaskUpdate(messages, { lastUserCount: 0 })
  assert.equal(firstEvaluation.userCount, 3)
  assert.equal(firstEvaluation.taskText.includes("把全局 Git 用户名从 old 改为 new"), true)
  assert.equal(firstEvaluation.taskText.includes("全局 git 用户名已改好。"), true)
  assert.equal(firstEvaluation.taskText.includes("先启用 Orchestrator。"), true)
})

test("summarizeTaskUpdate handles attachment-only new turns and ignores non-array input", () => {
  assert.deepEqual(summarizeTaskUpdate(undefined, { lastUserCount: 0 }), { userCount: 0, taskText: "" })
  const messages = [
    { type: "user", text: "old request" },
    { type: "assistant", content: [{ type: "text", text: "old answer" }] },
    { type: "user", text: "" },
    { type: "assistant", content: [{ type: "text", text: "analysis of the new screenshot" }] },
  ]
  assert.deepEqual(summarizeTaskUpdate(messages, { lastUserCount: 1 }), {
    userCount: 2,
    taskText: "Assistant: analysis of the new screenshot",
  })
})

test("summarizeTaskUpdate tracks the evaluated user ID and selects only later turns", () => {
  const messages = [
    { id: "usr_1", type: "user", time: { created: 100 }, text: "original request" },
    { id: "msg_1", type: "assistant", time: { created: 110 }, content: [{ type: "text", text: "old answer" }] },
    { id: "usr_2", type: "user", time: { created: 200 }, text: "second request" },
    { id: "msg_2", type: "assistant", time: { created: 210 }, content: [{ type: "text", text: "second answer" }] },
  ]
  const unchanged = summarizeTaskUpdate(messages, {
    lastUserCount: 2,
    lastUserID: "usr_2",
    updatedAt: 300,
  })
  assert.equal(unchanged.userCount, 2)
  assert.equal(unchanged.taskText, "")
  assert.equal(unchanged.latestUserID, "usr_2")
  assert.equal(unchanged.latestUserAt, 200)

  const followUp = [
    ...messages,
    { id: "usr_3", type: "user", time: { created: 400 }, text: "follow-up request" },
    { id: "msg_3", type: "assistant", time: { created: 410 }, content: [{ type: "text", text: "follow-up answer" }] },
  ]
  assert.deepEqual(
    summarizeTaskUpdate(followUp, { lastUserCount: 2, lastUserID: "usr_2", updatedAt: 300 }),
    {
      userCount: 3,
      taskText: "User: follow-up request\n\nAssistant: follow-up answer",
      latestUserID: "usr_3",
      latestUserAt: 400,
    },
  )
})

test("summarizeTaskUpdate resets progress after compaction removes the anchor or renumbers legacy context", () => {
  const compacted = [
    { id: "usr_after", type: "user", time: { created: 500 }, text: "compacted follow-up" },
    { id: "msg_after", type: "assistant", time: { created: 510 }, content: [{ type: "text", text: "new answer" }] },
  ]
  const expected = {
    userCount: 1,
    taskText: "User: compacted follow-up\n\nAssistant: new answer",
    latestUserID: "usr_after",
    latestUserAt: 500,
  }
  assert.deepEqual(summarizeTaskUpdate(compacted, { lastUserCount: 13, lastUserID: "usr_removed", updatedAt: 100 }), expected)
  assert.deepEqual(summarizeTaskUpdate(compacted, { lastUserCount: 13, updatedAt: 100 }), expected)

  // No new messages since the last update: legacy state remains idle rather than re-calling the model.
  assert.equal(summarizeTaskUpdate(compacted, { lastUserCount: 13, updatedAt: 600 }).taskText, "")
})

test("summarizeConversation tolerates attachment-only and non-array input", () => {
  assert.deepEqual(summarizeConversation(undefined), {
    userCount: 0,
    firstUserText: "",
    recentText: "",
    hasText: false,
  })

  const summary = summarizeConversation([
    { type: "user", text: "" },
    { type: "assistant", content: [{ type: "text", text: "Here is the screenshot analysis." }] },
  ])
  assert.equal(summary.userCount, 1)
  assert.equal(summary.firstUserText, "")
  assert.equal(summary.recentText, "Assistant: Here is the screenshot analysis.")
  assert.equal(summary.hasText, true)
})

test("parseTitleResponse cleans common model output formats", () => {
  const cases: Array<[string, string | undefined]> = [
    ['"Login API 500 error"', "Login API 500 error"],
    ["Title: Fix login flow", "Fix login flow"],
    ["标题：修复登录流程。", "修复登录流程"],
    ["**Credential refresh tokens**", "Credential refresh tokens"],
    ["`app.js failure`", "app.js failure"],
    ["```text\nCache layer vs v1\n```", "Cache layer vs v1"],
    ["<title>Docker deploy notes</title>", "Docker deploy notes"],
    ["First line title\nSecond line explanation", "First line title"],
    ["Issue #412 setup", "Issue #412 setup"],
    ["", undefined],
    ["   \n ", undefined],
    ["...", undefined],
  ]

  for (const [input, expected] of cases) {
    const parsed = parseTitleResponse(input, 60)
    if (expected === undefined) assert.equal(parsed.kind, "empty", JSON.stringify(input))
    else assert.deepEqual(parsed, { kind: "title", value: expected }, JSON.stringify(input))
  }
})

test("parseSegmentedTitleResponse normalizes icon + object｜goal titles", () => {
  const cases: Array<[string, string]> = [
    ["🔍 登录接口 500｜鉴权中间件排查", "🔍 登录接口 500｜鉴权中间件排查"],
    ["💻 插件开发 | 可视化配置", "💻 插件开发｜可视化配置"],
    ['{"icon":"💻","subject":"登录接口","goal":"修复 500 错误"}', "💻 登录接口｜修复 500 错误"],
    ["🔍｜登录接口｜鉴权排查", "🔍 登录接口｜鉴权排查"],
    ["🔍 登录接口排查：鉴权中间件", "🔍 登录接口排查｜鉴权中间件"],
    ["登录接口 500 排查", "🔍 登录接口 500｜排查"],
    ["fix websocket reconnect", "💻 WebSocket Reconnect｜Fix"],
  ]
  for (const [input, expected] of cases) {
    assert.deepEqual(parseSegmentedTitleResponse(input, 60), { kind: "title", value: expected }, input)
  }
  assert.deepEqual(parseSegmentedTitleResponse("KEEP", 60, { allowKeep: true }), { kind: "keep" })
  assert.deepEqual(parseSegmentedTitleResponse("KEEP", 60), { kind: "empty" })
})

test("plain native titles become concise instead of generic filler or clipped prefixes", () => {
  const cases: Array<[string, string]> = [
    ["sw-license offline issuance CLI", "💻 sw-license｜Offline Issuance"],
    ["Rust 授权接入与 Word 试用水印截断", "💻 Rust 授权接入｜Word 试用水印截断"],
    ["Sourcewright 真机复验", "🧪 Sourcewright｜真机复验"],
    ["Sourcewright.app 实窗走查与 ego-browser 全态验收", "🧪 Sourcewright.app｜实窗走查与全态验收"],
    ["websocket_connection_limit_reached response timeout", "🔍 WebSocket 连接上限｜响应超时"],
    ["OpenCode 插件命名与决策", "💻 OpenCode 插件命名｜决策"],
    ["系统性能优化", "💻 系统性能｜优化"],
  ]
  for (const [input, expected] of cases) {
    const parsed = parseSegmentedTitleResponse(input)
    assert.deepEqual(parsed, { kind: "title", value: expected }, input)
    if (parsed.kind === "title") {
      assert.equal(Array.from(parsed.value).length <= TITLE_MAX_LENGTH, true, input)
      assert.equal(parsed.value.includes("要点梳理"), false, input)
    }
  }
})

test("parseSegmentedTitleResponse enforces total length and preserves structure", () => {
  const parsed = parseSegmentedTitleResponse(
    "💻 很长的对象名称测试｜这是一个非常长的目标描述用来测试截断行为",
    24,
  )
  assert.equal(parsed.kind, "title")
  if (parsed.kind === "title") {
    assert.equal(Array.from(parsed.value).length <= 24, true)
    assert.match(parsed.value, /^💻 .+｜/)
  }

  const plain = parseSegmentedTitleResponse("排查登录接口500错误", 12)
  assert.equal(plain.kind, "title")
  if (plain.kind === "title") assert.equal(Array.from(plain.value).length <= 12, true)

  const verbose = parseSegmentedTitleResponse(
    "🔍 WebSocket 连接超时问题排查｜Key 探测与重试策略详细分析",
  )
  assert.equal(verbose.kind, "title")
  if (verbose.kind === "title") assert.equal(Array.from(verbose.value).length <= TITLE_MAX_LENGTH, true)
})

test("cleanPromptText strips instruction noise for local titles", () => {
  assert.equal(cleanPromptText("帮我排查登录接口 500 错误，重点看鉴权中间件，只回复收到，不要改代码"), "排查登录接口 500 错误，重点看鉴权中间件")
  assert.equal(cleanPromptText("整理 Docker 发布检查清单，只回复完成"), "整理 Docker 发布检查清单")
  assert.equal(cleanPromptText("子任务：补充发布说明\n更多内容"), "补充发布说明")
  assert.equal(cleanPromptText("只回复：ok"), "")
  assert.equal(cleanPromptText("   "), "")
})

test("formatTitlePreview is local and returns structured segments", () => {
  assert.deepEqual(formatTitlePreview("登录接口 500｜鉴权中间件排查"), {
    before: "登录接口 500｜鉴权中间件排查",
    title: "🔍 登录接口 500｜鉴权中间件排查",
    icon: "🔍",
    subject: "登录接口 500",
    goal: "鉴权中间件排查",
  })
  assert.deepEqual(formatTitlePreview("💻 插件开发 | 可视化配置"), {
    before: "💻 插件开发 | 可视化配置",
    title: "💻 插件开发｜可视化配置",
    icon: "💻",
    subject: "插件开发",
    goal: "可视化配置",
  })
  assert.equal(formatTitlePreview("   "), undefined)
  assert.deepEqual(splitSegmentedTitle("📊 本月进展｜汇报材料"), {
    title: "📊 本月进展｜汇报材料",
    icon: "📊",
    subject: "本月进展",
    goal: "汇报材料",
  })
})

test("API keys are only allowed over HTTPS or loopback HTTP", () => {
  assert.equal(API_KEY_MAX_LENGTH, 2560)
  assert.equal(apiKeyAllowedForUrl("https://api.openai.com/v1/chat/completions"), true)
  assert.equal(apiKeyAllowedForUrl("http://localhost:11434/v1/chat/completions"), true)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1:8080/v1/chat/completions"), true)
  assert.equal(apiKeyAllowedForUrl("http://127.2.3.4/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://[::1]:8080/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://api.example.com/v1/chat/completions"), false)
  assert.equal(apiKeyAllowedForUrl("ftp://localhost/v1"), false)
  assert.equal(apiKeyAllowedForUrl("not a url"), false)
})

test("loopback HTTP requires a strict 127.0.0.0/8 dotted quad, never a 127. prefix hostname", () => {
  // Public/misconfigured lookalikes must never receive Authorization: Bearer <key> in plaintext.
  assert.equal(apiKeyAllowedForUrl("http://127.evil.com/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1.nip.io/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.999.0.1/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.256/v1"), false)
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1.evil.example/v1"), false)
  // Genuine loopback, *.localhost and HTTPS stay allowed.
  assert.equal(apiKeyAllowedForUrl("http://127.0.0.1:8080/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://127.0.1.1/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://127.255.255.254/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://[::1]:8080/v1"), true)
  assert.equal(apiKeyAllowedForUrl("http://sub.localhost/v1"), true)
  assert.equal(apiKeyAllowedForUrl("https://api.example.com/v1"), true)
})

test("title decisions restore only valid records and keep newest history capped", () => {
  const valid: TitleDecision = {
    id: "d1",
    time: 1_798_265_000_000,
    sessionID: "ses_current",
    previousTitle: "🔍 旧标题｜保持",
    title: "🔍 新标题｜改名",
    action: "renamed",
    mode: "custom",
    model: "gpt-5.4",
    reason: "任务结束评估 · 模型更新标题",
  }
  const kept: TitleDecision = {
    ...valid,
    id: "d2",
    previousTitle: valid.title,
    title: valid.title,
    action: "kept",
    reason: "任务结束评估 · 模型选择保持",
  }
  const normalized = normalizeDecisions([
    kept,
    { ...valid, id: "bad-action", action: "skip" },
    { ...valid, id: "bad-mode", mode: "cloud" },
    { ...kept, id: "d2" },
    valid,
  ])
  assert.deepEqual(normalized.map((item) => item.id), ["d2", "d1"])
  assert.equal(normalized[0]?.action, "kept")
  assert.deepEqual(normalizeDecisions({ nope: true }), [])

  let history: TitleDecision[] = []
  for (let i = 0; i < DECISION_LIMIT + 4; i += 1) {
    history = appendDecision(history, { ...valid, id: `d-${i}`, time: valid.time + i })
  }
  assert.equal(history.length, DECISION_LIMIT)
  assert.equal(history[0]?.id, `d-${DECISION_LIMIT + 3}`)
  assert.equal(history.at(-1)?.id, `d-4`)
  assert.equal(appendDecision(history, { ...valid, id: "d-3" })[0]?.id, "d-3")
  assert.equal(appendDecision(history, { ...valid, id: "d-3" }).filter((item) => item.id === "d-3").length, 1)
})

test("session state preserves provisional preset titles separately from tracked auto titles", () => {
  assert.equal(readSessionState(undefined), undefined)
  assert.deepEqual(
    readSessionState({ manual: false, presetTitle: " Sourcewright 1A 文档与源码引擎修复 ", createdAt: 100, updatedAt: 120 }),
    { manual: false, presetTitle: "Sourcewright 1A 文档与源码引擎修复", createdAt: 100, updatedAt: 120 },
  )
  assert.deepEqual(
    readSessionState({
      manual: false,
      autoTitle: "💻 插件｜修复",
      lastUserCount: 3,
      lastUserID: " usr_123 ",
      createdAt: 100,
      updatedAt: 200,
    }),
    {
      manual: false,
      autoTitle: "💻 插件｜修复",
      lastUserCount: 3,
      lastUserID: "usr_123",
      createdAt: 100,
      updatedAt: 200,
    },
  )
})

test("only untouched creation-time manual markers are reclassified as preset titles", () => {
  const created = 1_798_270_924_743
  const legacy = { manual: true, createdAt: created + 7, updatedAt: created + 7 }
  assert.equal(isCreationTitleWindow(created, created + 7), true)
  assert.equal(isCreationTitleWindow(created, created + 2_001), false)
  assert.equal(isCreationTitleWindow(undefined, created), false)
  assert.equal(wasPresetTitleMarkedManual(legacy, created, "Sourcewright 1A 文档与源码引擎修复"), true)
  assert.equal(wasPresetTitleMarkedManual(legacy, created, "New session - 2026-12-26T07:42:04.743Z"), false)
  assert.equal(wasPresetTitleMarkedManual(legacy, created, ""), false)
  assert.equal(wasPresetTitleMarkedManual({ ...legacy, createdAt: created - 5_000 }, created, "任务"), false)
  assert.equal(wasPresetTitleMarkedManual({ ...legacy, autoTitle: "💻 自动标题｜已修改" }, created, "任务"), false)
  assert.equal(wasPresetTitleMarkedManual({ ...legacy, presetTitle: "任务" }, created, "任务"), false)
  assert.equal(wasPresetTitleMarkedManual({ ...legacy, lastUserCount: 1 }, created, "任务"), false)
  assert.equal(wasPresetTitleMarkedManual({ ...legacy, updatedAt: created + 500 }, created, "任务"), false)
  assert.equal(
    wasPresetTitleMarkedManual({ ...legacy, createdAt: created + 1_000, updatedAt: created + 1_000 }, created + 10_000, "任务"),
    false,
  )
})
