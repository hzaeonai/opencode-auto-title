import assert from "node:assert/strict"
import { test } from "node:test"

import plugin from "../src/index.ts"

interface FakeSession {
  id: string
  title: string
  parentID?: string
  location: { directory: string; workspaceID?: string | null }
  time: { created: number; updated: number }
}

const LOCATION = { directory: "/tmp/dispatch-project", workspaceID: null }

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`timed out waiting for ${label}`)
}

function createHarness(input: {
  sessions: FakeSession[]
  events?: Array<Record<string, unknown>>
  stored?: Record<string, unknown>
  fetchedTitles?: string[]
  hookFailures?: string[]
  location?: { directory: string; workspaceID?: string | null }
  contextMessages?: unknown[]
  backingStorage?: Map<string, unknown>
  customURL?: string
  fetchGate?: Promise<void>
  onFetch?: () => void
  updateError?: boolean
}) {
  const location = input.location ?? LOCATION
  const customURL = input.customURL ?? "https://model.example/v1"
  const contextMessages = input.contextMessages ?? [
    { type: "user", text: "完成 Sourcewright 1A 的文档与源码引擎修复，并补充验证。" },
    { type: "assistant", content: [{ type: "text", text: "已完成文档与源码引擎修复。" }] },
  ]
  const storage =
    input.backingStorage ?? new Map<string, unknown>(Object.entries(input.stored ?? {}).map(([key, value]) => [key, clone(value)]))
  const sessions = new Map(input.sessions.map((session) => [session.id, session]))
  const hooks = new Map<string, (event: any) => unknown>()
  const rpcHandlers = new Map<string, (input: any) => unknown>()
  const updateCalls: Array<{ sessionID: string; title: string }> = []
  const requestBodies: Array<Record<string, unknown>> = []
  const requestHeaders: Array<Record<string, string>> = []
  let eventIndex = 0
  const events = input.events ?? []
  let fetchCalls = 0

  const ctx = {
    options: {
      mode: "custom",
      enabled: true,
      includeChildren: true,
      autoUpdate: true,
      custom: { url: customURL, model: "test-model", reasoningEffort: "off" },
    },
    location,
    storage: {
      get: async (key: string) => clone(storage.get(key)),
      set: async (key: string, value: unknown) => {
        storage.set(key, clone(value))
      },
      remove: async (key: string) => {
        storage.delete(key)
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => clone(sessions.get(sessionID)),
      context: async ({ sessionID }: { sessionID: string }) => {
        assert.ok(sessions.has(sessionID))
        return clone(contextMessages)
      },
      update: async ({ sessionID, title }: { sessionID: string; title: string }) => {
        if (input.updateError) throw new Error("title update rejected")
        const session = sessions.get(sessionID)
        assert.ok(session)
        session.title = title
        updateCalls.push({ sessionID, title })
      },
      hook: async (name: string, callback: (event: any) => unknown) => {
        if (input.hookFailures?.includes(name)) throw new Error(`host rejected ${name}`)
        hooks.set(name, callback)
        return { dispose: async () => {} }
      },
    },
    event: {
      subscribe: async function* () {
        while (eventIndex < events.length) {
          const event = events[eventIndex++] as {
            type?: string
            data?: { sessionID?: string; title?: string }
          }
          if (event.type === "session.renamed" && event.data?.sessionID && typeof event.data.title === "string") {
            const session = sessions.get(event.data.sessionID)
            if (session) session.title = event.data.title
          }
          yield event
        }
      },
    },
    rpc: {
      register: async (_definition: unknown, handlers: Record<string, (input: any) => unknown>) => {
        for (const [name, handler] of Object.entries(handlers)) rpcHandlers.set(name, handler)
        return { dispose: async () => {} }
      },
    },
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: unknown, init?: { body?: string; headers?: Record<string, string> }) => {
    const target = typeof url === "string" ? url : url instanceof URL ? url.href : String(url)
    if (input.customURL && !target.startsWith(input.customURL)) return originalFetch(url as any, init as any)
    fetchCalls += 1
    requestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
    requestHeaders.push({ ...(init?.headers ?? {}) })
    input.onFetch?.()
    if (input.fetchGate) await input.fetchGate
    const title = input.fetchedTitles?.[fetchCalls - 1] ?? "💻 Sourcewright｜文档与源码引擎修复"
    return new Response(JSON.stringify({ choices: [{ message: { content: title } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch

  const restore = () => {
    globalThis.fetch = originalFetch
  }

  return {
    ctx: ctx as any,
    storage,
    sessions,
    hooks,
    rpcHandlers,
    updateCalls,
    requestBodies,
    requestHeaders,
    get fetchCalls() {
      return fetchCalls
    },
    restore,
  }
}

test("external dispatcher preset titles are evaluated and renamed at task completion", async () => {
  const started = 1_798_270_924_743
  const sessionID = "ses_dispatch_preset"
  const preset = "Sourcewright 1A 文档与源码引擎修复"
  const autoTitle = "💻 Sourcewright｜文档与源码引擎修复"
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: preset,
        location: LOCATION,
        time: { created: started, updated: started },
      },
    ],
    events: [
      { type: "session.created", location: LOCATION, data: { sessionID, title: preset } },
      { type: "session.renamed", location: LOCATION, data: { sessionID, title: preset } },
    ],
  })
  try {
    const dispose = await plugin.setup(harness.ctx)
    assert.equal(typeof dispose, "function")
    const stateKey = `auto-title:v1:${sessionID}`
    await waitFor(() => {
      const state = harness.storage.get(stateKey) as Record<string, unknown> | undefined
      return state?.presetTitle === preset && state.manual === false
    }, "preset title state")

    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })

    await waitFor(() => harness.sessions.get(sessionID)?.title === autoTitle, "renamed session title")
    assert.equal(harness.fetchCalls, 1)
    assert.equal(harness.updateCalls.length, 1)
    assert.equal(harness.updateCalls[0]?.title, autoTitle)
    const state = harness.storage.get(stateKey) as Record<string, unknown>
    assert.equal(state.manual, false)
    assert.equal(state.autoTitle, autoTitle)
    assert.equal(state.presetTitle, undefined)
    assert.equal(state.lastUserCount, 1)

    const decisions = harness.storage.get("decisions:v1") as Array<Record<string, unknown>>
    assert.equal(decisions.length, 1)
    assert.equal(decisions[0]?.action, "renamed")
    assert.equal(decisions[0]?.previousTitle, preset)
    assert.equal(decisions[0]?.title, autoTitle)
    assert.equal(decisions[0]?.reason, "任务结束评估 · 模型更新标题")
    if (typeof dispose === "function") await dispose()
  } finally {
    harness.restore()
  }
})

test("task-end updates title from the rolling mainline and recent multi-turn window", async () => {
  const started = 1_798_420_600_000
  const sessionID = "ses_task_end_direction"
  const staleTitle = "💻 Git 用户名｜全局改名"
  const nextTitle = "💻 OpenCode 定制｜插件与模型调优"
  const originalRequest = "把全局 Git 用户名从 old 改为 new"
  const originalAnswer =
    "GIT_RAW_ANSWER：已修改全局 Git 用户名，这个旧任务的详细结论不应该整段反复发送给标题模型；旧任务已经完全结束，不应让这句历史结论影响后续对所有新任务和当前会话主线的判断。"
  const turns = [
    [originalRequest, originalAnswer],
    ["oh-my-opencode 插件，多智能体协作是怎么做的？", "它依靠 OpenCode 原生子代理协作。"],
    ["Go 套餐的模型应该怎么配置？", "已保存 Go 套餐的模型路由。"],
    ["Context Mode 应该怎么接入？", "已接入 Context Mode 并验证。"],
    ["插件设置页的入口在哪里？", "入口在 设置 → 会话自动命名。"],
    ["自动标题总是回到 Git，应该按整个会话主线命名", "已改为持续更新的会话方向简报。"],
  ] as const
  const contextMessages = turns.flatMap(([user, answer], index) => [
    { id: `usr_${index + 1}`, type: "user", time: { created: started + index * 100 }, text: user },
    {
      id: `msg_${index + 1}`,
      type: "assistant",
      time: { created: started + index * 100 + 10 },
      content: [{ type: "text", text: answer }],
    },
  ])
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: staleTitle,
        location: LOCATION,
        time: { created: started, updated: started + 10_000 },
      },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        autoTitle: staleTitle,
        manual: false,
        lastUserCount: 5,
        lastUserID: "usr_5",
        createdAt: started + 10,
        updatedAt: started + 500,
      },
    },
    contextMessages,
    fetchedTitles: [nextTitle],
  })
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })

    await waitFor(() => harness.sessions.get(sessionID)?.title === nextTitle, "direction-aware task-end rename")
    assert.equal(harness.fetchCalls, 1)
    assert.equal(harness.updateCalls.length, 1)
    assert.equal(harness.updateCalls[0]?.title, nextTitle)

    const body = harness.requestBodies[0] as { messages?: Array<{ role: string; content: string }> }
    const prompt = body.messages?.find((message) => message.role === "user")?.content ?? ""
    assert.equal(prompt.includes(`Current title: ${staleTitle}`), true)
    assert.equal(prompt.includes("Conversation direction brief"), true)
    assert.equal(prompt.includes("Do not title it after just the last question or after one early task"), true)
    assert.equal(prompt.includes("按整个会话主线命名"), true)
    assert.equal(prompt.includes("已改为持续更新的会话方向简报。"), true)
    assert.equal(prompt.includes("Go 套餐的模型应该怎么配置？"), true)
    assert.equal(prompt.includes("Context Mode 应该怎么接入？"), true)
    assert.equal(prompt.includes("多智能体协作是怎么做的"), true)
    assert.equal(prompt.includes(originalAnswer), false)
    assert.equal(prompt.includes("Original user message"), false)
    assert.equal(prompt.includes("Current task (latest request and its answer)"), false)
    const [earlier, recent] = prompt.split("Recent exchanges")
    assert.ok(earlier && recent)
    assert.match(earlier!, /Earlier milestones/)
    assert.match(earlier!, /把全局 Git 用户名从 old 改为 new/)
    assert.equal(recent!.includes("把全局 Git 用户名"), false)
    assert.match(recent!, /Context Mode 应该怎么接入？/)

    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.manual, false)
    assert.equal(state.autoTitle, nextTitle)
    assert.equal(state.lastUserCount, 6)
    assert.equal(state.lastUserID, "usr_6")
    const digest = state.directionDigest as string[]
    assert.equal(digest.length, 6)
    assert.match(digest[0]!, /全局 Git 用户名/)
    assert.match(digest[5]!, /会话方向简报/)
    const decisions = harness.storage.get("decisions:v1") as Array<Record<string, unknown>>
    assert.equal(decisions[0]?.action, "renamed")
    assert.equal(decisions[0]?.previousTitle, staleTitle)
    assert.equal(decisions[0]?.title, nextTitle)
    assert.equal(decisions[0]?.reason, "任务结束评估 · 模型更新标题")
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("task-end follow-ups evaluate the new turn with mainline context and can KEEP a still-accurate title", async () => {
  const started = 1_798_420_700_000
  const sessionID = "ses_task_end_followup"
  const title = "💬 多智能体协作｜启用与监控"
  const earlierRequest = "多智能体插件怎么协作？"
  const followupRequest = "如果要使用这个模式，该怎么监控管理？"
  const followupAnswer = "在 Orchestrator 模式中查看子代理状态与任务列表。"
  const turns = [
    ["把全局 Git 用户名从 old 改为 new", "全局 git 用户名已改好。"],
    [earlierRequest, "它依靠原生子代理协作。"],
    ["这种模式有哪些角色分工？", "Planner 负责拆解，Executor 负责实现。"],
    ["如何切换到 Orchestrator 模式？", "在设置中启用并选择该模式。"],
    [followupRequest, followupAnswer],
  ] as const
  const contextMessages = turns.flatMap(([user, answer], index) => [
    { id: `usr_${index + 1}`, type: "user", time: { created: started + index * 100 }, text: user },
    {
      id: `msg_${index + 1}`,
      type: "assistant",
      time: { created: started + index * 100 + 10 },
      content: [{ type: "text", text: answer }],
    },
  ])
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title,
        location: LOCATION,
        time: { created: started, updated: started + 1_000 },
      },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        autoTitle: title,
        manual: false,
        lastUserCount: 4,
        lastUserID: "usr_4",
        createdAt: started + 10,
        updatedAt: started + 20,
      },
    },
    contextMessages,
    fetchedTitles: ["KEEP"],
  })
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })

    await waitFor(() => {
      const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown> | undefined
      return state?.lastUserCount === 5 && state?.lastUserID === "usr_5"
    }, "follow-up evaluation state")
    assert.equal(harness.sessions.get(sessionID)?.title, title)
    assert.equal(harness.fetchCalls, 1)
    assert.equal(harness.updateCalls.length, 0)

    const body = harness.requestBodies[0] as { messages?: Array<{ role: string; content: string }> }
    const prompt = body.messages?.find((message) => message.role === "user")?.content ?? ""
    assert.equal(prompt.includes(followupRequest), true)
    assert.equal(prompt.includes(followupAnswer), true)
    assert.equal(prompt.includes(earlierRequest), true)
    assert.equal(prompt.includes("这种模式有哪些角色分工？"), true)
    assert.equal(prompt.includes("Original user message"), false)
    assert.equal(prompt.includes("Current task (latest request and its answer)"), false)
    const [earlier, recent] = prompt.split("Recent exchanges")
    assert.ok(earlier && recent)
    assert.equal(recent!.includes("把全局 Git 用户名"), false)
    assert.match(recent!, /多智能体插件怎么协作？/)

    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.manual, false)
    assert.equal(state.autoTitle, title)
    const digest = state.directionDigest as string[]
    assert.equal(digest.length, 5)
    assert.match(digest[4]!, /该怎么监控管理/)
    const decisions = harness.storage.get("decisions:v1") as Array<Record<string, unknown>>
    assert.equal(decisions[0]?.action, "kept")
    assert.equal(decisions[0]?.reason, "任务结束评估 · 模型选择保持")
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("task-end resumes after compaction even when the active user count drops", async () => {
  const started = 1_798_420_800_000
  const sessionID = "ses_compacted_context"
  const staleTitle = "💻 旧任务｜标题过时"
  const nextTitle = "💬 压缩后任务｜新主题"
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: staleTitle,
        location: LOCATION,
        time: { created: started, updated: started + 6_000 },
      },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        autoTitle: staleTitle,
        manual: false,
        lastUserCount: 13,
        createdAt: started + 10,
        updatedAt: started + 100,
      },
    },
    contextMessages: [
      {
        id: "usr_after_compaction",
        type: "user",
        time: { created: started + 5_000 },
        text: "压缩完成后继续处理新任务",
      },
      {
        id: "msg_after_compaction",
        type: "assistant",
        time: { created: started + 5_100 },
        content: [{ type: "text", text: "已开始处理这个新任务。" }],
      },
    ],
    fetchedTitles: [nextTitle],
  })
  try {
    const dispose = await plugin.setup(harness.ctx)
    assert.equal(typeof dispose, "function")
    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })

    await waitFor(() => harness.sessions.get(sessionID)?.title === nextTitle, "post-compaction rename")
    assert.equal(harness.fetchCalls, 1)
    assert.equal(harness.updateCalls.length, 1)
    const body = harness.requestBodies[0] as { messages?: Array<{ role: string; content: string }> }
    const prompt = body.messages?.find((message) => message.role === "user")?.content ?? ""
    assert.equal(prompt.includes("Conversation direction brief"), true)
    assert.equal(prompt.includes("Recent exchanges"), true)
    assert.equal(prompt.includes("压缩完成后继续处理新任务"), true)
    assert.equal(prompt.includes("已开始处理这个新任务。"), true)

    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.manual, false)
    assert.equal(state.autoTitle, nextTitle)
    assert.equal(state.lastUserCount, 1)
    assert.equal(state.lastUserID, "usr_after_compaction")
    assert.deepEqual(state.directionDigest, [
      "User: 压缩完成后继续处理新任务 → Assistant: 已开始处理这个新任务。",
    ])
    if (typeof dispose === "function") await dispose()
  } finally {
    harness.restore()
  }
})

test("task-end keeps rolling mainline milestones after compaction removes evaluated turns", async () => {
  const started = 1_798_420_900_000
  const sessionID = "ses_compacted_direction_digest"
  const staleTitle = "💻 Git 用户名｜全局改名"
  const nextTitle = "💻 OpenCode 定制｜插件与模型调优"
  const earlierMilestones = [
    "User: 配置多智能体插件与模型路由 → Assistant: 已启用编排器并配置模型套餐。",
    "User: 优化 OpenCode 设置页与上下文模式 → Assistant: 已完成接入并整理设置入口。",
  ]
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: staleTitle,
        location: LOCATION,
        time: { created: started, updated: started + 9_000 },
      },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        autoTitle: staleTitle,
        manual: false,
        lastUserCount: 8,
        lastUserID: "usr_removed_by_compaction",
        directionDigest: earlierMilestones,
        createdAt: started + 10,
        updatedAt: started + 100,
      },
    },
    contextMessages: [
      {
        id: "usr_after_compaction",
        type: "user",
        time: { created: started + 8_000 },
        text: "现在继续完善自动标题的主线判断",
      },
      {
        id: "msg_after_compaction",
        type: "assistant",
        time: { created: started + 8_100 },
        content: [{ type: "text", text: "已改为滚动方向摘要。" }],
      },
    ],
    fetchedTitles: [nextTitle],
  })
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })

    await waitFor(() => harness.sessions.get(sessionID)?.title === nextTitle, "post-compaction direction rename")
    const body = harness.requestBodies[0] as { messages?: Array<{ role: string; content: string }> }
    const prompt = body.messages?.find((message) => message.role === "user")?.content ?? ""
    assert.equal(prompt.includes("Conversation direction brief"), true)
    assert.equal(prompt.includes("Earlier milestones"), true)
    assert.equal(prompt.includes("配置多智能体插件与模型路由"), true)
    assert.equal(prompt.includes("优化 OpenCode 设置页与上下文模式"), true)
    assert.equal(prompt.includes("现在继续完善自动标题的主线判断"), true)
    assert.equal(prompt.includes("已改为滚动方向摘要。"), true)

    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.autoTitle, nextTitle)
    assert.equal(state.lastUserID, "usr_after_compaction")
    assert.deepEqual(state.directionDigest, [
      ...earlierMilestones,
      "User: 现在继续完善自动标题的主线判断 → Assistant: 已改为滚动方向摘要。",
    ])
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("idle initializes a rolling direction digest without a new model call", async () => {
  const started = 1_798_421_000_000
  const sessionID = "ses_direction_digest_seed"
  const title = "💻 OpenCode 定制｜插件与模型调优"
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title,
        location: LOCATION,
        time: { created: started, updated: started + 2_000 },
      },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        autoTitle: title,
        manual: false,
        lastUserCount: 2,
        createdAt: started + 10,
        updatedAt: started + 100,
      },
    },
    contextMessages: [
      {
        id: "usr_1",
        type: "user",
        time: { created: started + 20 },
        text: "配置多智能体插件",
      },
      {
        id: "msg_1",
        type: "assistant",
        time: { created: started + 30 },
        content: [{ type: "text", text: "已启用编排器。" }],
      },
      {
        id: "usr_2",
        type: "user",
        time: { created: started + 40 },
        text: "再接入上下文模式",
      },
      {
        id: "msg_2",
        type: "assistant",
        time: { created: started + 50 },
        content: [{ type: "text", text: "上下文模式已接入。" }],
      },
    ],
  })
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })
    await waitFor(() => {
      const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown> | undefined
      return Array.isArray(state?.directionDigest) && (state.directionDigest as string[]).length === 2
    }, "seeded rolling direction digest")
    assert.equal(harness.fetchCalls, 0)
    assert.equal(harness.updateCalls.length, 0)
    assert.equal(harness.sessions.get(sessionID)?.title, title)
    assert.equal(harness.storage.has("decisions:v1"), false)
    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.lastUserCount, 2)
    assert.equal(state.manual, false)
    assert.equal(state.autoTitle, title)
    assert.match((state.directionDigest as string[])[0]!, /配置多智能体插件/)
    assert.equal(state.lastUserID, undefined)
    assert.equal(state.updatedAt, started + 100)
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("workspace plugin instances preserve decisions and usage written by one another", async () => {
  const started = 1_798_420_900_000
  const shared = new Map<string, unknown>()
  const locA = { directory: "/tmp/shared-storage-a", workspaceID: null }
  const locB = { directory: "/tmp/shared-storage-b", workspaceID: null }
  const sessionA = "ses_shared_a"
  const sessionB1 = "ses_shared_b1"
  const sessionB2 = "ses_shared_b2"
  const titleA = "💻 项目甲｜更新标题"
  const titleB1 = "💻 项目乙｜任务一"
  const titleB2 = "💻 项目乙｜任务二"
  const bContext: unknown[] = [
    { id: "usr_b0", type: "user", time: { created: started + 1 }, text: "最初的旧请求" },
    { id: "msg_b0", type: "assistant", time: { created: started + 2 }, content: [{ type: "text", text: "最初的处理结果。" }] },
    { id: "usr_b1", type: "user", time: { created: started + 10 }, text: "项目乙的第一个新任务" },
    { id: "msg_b1", type: "assistant", time: { created: started + 20 }, content: [{ type: "text", text: "已完成第一个新任务。" }] },
  ]
  const a = createHarness({
    sessions: [
      { id: sessionA, title: "待更新的甲标题", location: locA, time: { created: started, updated: started + 1_000 } },
    ],
    backingStorage: shared,
    location: locA,
    fetchedTitles: [titleA],
  })
  const b = createHarness({
    sessions: [
      { id: sessionB1, title: "待更新的乙标题一", location: locB, time: { created: started, updated: started + 1_000 } },
      { id: sessionB2, title: "待更新的乙标题二", location: locB, time: { created: started, updated: started + 1_000 } },
    ],
    backingStorage: shared,
    contextMessages: bContext,
    customURL: "https://model-b.example/v1",
    location: locB,
    fetchedTitles: [titleB1, titleB2],
  })
  let disposeA: (() => Promise<void>) | undefined
  let disposeB: (() => Promise<void>) | undefined
  try {
    disposeA = (await plugin.setup(a.ctx)) as () => Promise<void>
    disposeB = (await plugin.setup(b.ctx)) as () => Promise<void>
    const idleA = a.hooks.get("experimental.idle")
    const idleB = b.hooks.get("experimental.idle")
    assert.ok(idleA)
    assert.ok(idleB)

    idleB({ sessionID: sessionB1, background: [] })
    await waitFor(() => {
      const decisions = shared.get("decisions:v1") as Array<Record<string, unknown>> | undefined
      const usage = shared.get("usage:v1") as { totals?: { requests?: number } } | undefined
      return decisions?.length === 1 && usage?.totals?.requests === 1
    }, "first B decision and usage")

    idleA({ sessionID: sessionA, background: [] })
    await waitFor(() => {
      const decisions = shared.get("decisions:v1") as Array<Record<string, unknown>> | undefined
      const usage = shared.get("usage:v1") as { totals?: { requests?: number } } | undefined
      return (
        decisions?.some((item) => item.sessionID === sessionA) === true &&
        usage?.totals?.requests === 2
      )
    }, "A decision and usage")

    bContext.push(
      { id: "usr_b2", type: "user", time: { created: started + 30 }, text: "项目乙的第二个新任务" },
      { id: "msg_b2", type: "assistant", time: { created: started + 40 }, content: [{ type: "text", text: "已完成第二个新任务。" }] },
    )
    idleB({ sessionID: sessionB2, background: [] })
    await waitFor(() => {
      const decisions = shared.get("decisions:v1") as Array<Record<string, unknown>> | undefined
      return decisions?.[0]?.title === titleB2
    }, "second B decision")

    const decisions = shared.get("decisions:v1") as Array<Record<string, unknown>>
    assert.deepEqual(
      decisions.map((item) => item.sessionID).sort(),
      [sessionA, sessionB1, sessionB2].sort(),
    )
    const usage = shared.get("usage:v1") as { totals?: { requests?: number; successes?: number } }
    assert.equal(usage.totals?.requests, 3)
    assert.equal(usage.totals?.successes, 3)
  } finally {
    if (disposeB) await disposeB()
    if (disposeA) await disposeA()
    b.restore()
    a.restore()
  }
})

test("a human rename during an in-flight KEEP evaluation stays protected", async () => {
  const started = 1_798_421_000_000
  const sessionID = "ses_keep_race"
  const autoTitle = "💻 自动标题｜旧任务"
  const manualTitle = "我的手动标题"
  let releaseFetch: (() => void) | undefined
  let enteredFetch: (() => void) | undefined
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve
  })
  const fetchEntered = new Promise<void>((resolve) => {
    enteredFetch = resolve
  })
  const harness = createHarness({
    sessions: [
      { id: sessionID, title: autoTitle, location: LOCATION, time: { created: started, updated: started + 1_000 } },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        autoTitle,
        manual: false,
        lastUserCount: 1,
        createdAt: started + 10,
        updatedAt: started + 10,
      },
    },
    contextMessages: [
      { id: "usr_old", type: "user", time: { created: started + 1 }, text: "先处理旧任务" },
      { id: "msg_old", type: "assistant", time: { created: started + 2 }, content: [{ type: "text", text: "旧任务已经完成。" }] },
      { id: "usr_new", type: "user", time: { created: started + 3 }, text: "开始新的任务" },
      { id: "msg_new", type: "assistant", time: { created: started + 4 }, content: [{ type: "text", text: "新任务已经处理。" }] },
    ],
    fetchedTitles: ["KEEP"],
    fetchGate,
    onFetch: () => enteredFetch?.(),
  })
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })
    await fetchEntered

    const liveSession = harness.sessions.get(sessionID)
    assert.ok(liveSession)
    liveSession.title = manualTitle
    liveSession.time.updated = Date.now()
    harness.storage.set(`auto-title:v1:${sessionID}`, {
      manual: true,
      createdAt: started + 10,
      updatedAt: Date.now(),
    })
    releaseFetch?.()
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(harness.sessions.get(sessionID)?.title, manualTitle)
    assert.equal(harness.updateCalls.length, 0)
    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.manual, true)
    assert.equal(state.autoTitle, undefined)
    assert.equal(state.lastUserCount, undefined)
    assert.equal(harness.storage.has("decisions:v1"), false)
  } finally {
    releaseFetch?.()
    if (dispose) await dispose()
    harness.restore()
  }
})

test("a failed manual normalization keeps the manual-title marker", async () => {
  const started = 1_798_421_100_000
  const sessionID = "ses_normalize_failure"
  const manualTitle = "我的手动标题"
  const harness = createHarness({
    sessions: [
      { id: sessionID, title: manualTitle, location: LOCATION, time: { created: started, updated: started + 1_000 } },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        manual: true,
        createdAt: started + 10,
        updatedAt: started + 10,
      },
    },
    fetchedTitles: ["💻 手动标题｜规范整理"],
    updateError: true,
  })
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const result = (await harness.rpcHandlers.get("normalizeSession")!({ sessionID })) as Record<string, unknown>
    assert.equal(result.action, "error")
    assert.equal(harness.fetchCalls, 1)
    assert.equal(harness.updateCalls.length, 0)
    assert.equal(harness.sessions.get(sessionID)?.title, manualTitle)
    const body = harness.requestBodies[0] as { messages?: Array<{ role: string; content: string }> }
    const prompt = body.messages?.find((message) => message.role === "user")?.content ?? ""
    assert.equal(prompt.includes(`Current title: ${manualTitle}`), true)
    assert.equal(prompt.includes("Conversation direction brief"), true)
    assert.equal(prompt.includes("Recent exchanges"), true)
    assert.equal(prompt.includes("完成 Sourcewright 1A 的文档与源码引擎修复"), true)
    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.manual, true)
    assert.equal(state.autoTitle, undefined)
    assert.equal(harness.storage.has("decisions:v1"), false)
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("auto-title provenance is shared with another workspace plugin instance", async () => {
  const started = Date.now() - 60_000
  const sessionID = "ses_shared_provenance"
  const autoTitle = "💻 Sourcewright｜文档与源码引擎修复"
  const shared = new Map<string, unknown>()
  let releaseFetch: (() => void) | undefined
  let enteredFetch: (() => void) | undefined
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve
  })
  const fetchEntered = new Promise<void>((resolve) => {
    enteredFetch = resolve
  })
  const a = createHarness({
    sessions: [
      { id: sessionID, title: "", location: LOCATION, time: { created: started, updated: started } },
    ],
    backingStorage: shared,
    fetchedTitles: [autoTitle],
    fetchGate,
    onFetch: () => enteredFetch?.(),
  })
  const b = createHarness({
    sessions: [
      { id: sessionID, title: "", location: LOCATION, time: { created: started, updated: started } },
    ],
    backingStorage: shared,
    customURL: "https://model-b.example/v1",
    events: [{ type: "session.renamed", location: LOCATION, data: { sessionID, title: autoTitle } }],
  })
  let disposeA: (() => Promise<void>) | undefined
  let disposeB: (() => Promise<void>) | undefined
  try {
    disposeA = (await plugin.setup(a.ctx)) as () => Promise<void>
    const titleHook = a.hooks.get("title")
    assert.ok(titleHook)
    const event: { sessionID: string; system: unknown[]; result?: string } = {
      sessionID,
      system: [{ type: "text", text: "original native title instructions" }],
      result: undefined,
    }
    const titleRun = Promise.resolve(titleHook(event))
    await fetchEntered

    disposeB = (await plugin.setup(b.ctx)) as () => Promise<void>
    await waitFor(() => {
      const state = shared.get(`auto-title:v1:${sessionID}`) as Record<string, unknown> | undefined
      return state?.autoTitle === autoTitle && state.manual === false
    }, "shared auto-title provenance")

    releaseFetch?.()
    await titleRun
    assert.equal(event.result, autoTitle)
    assert.equal(b.sessions.get(sessionID)?.title, autoTitle)
    const state = shared.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.manual, false)
    assert.equal(state.autoTitle, autoTitle)
    assert.equal(state.presetTitle, undefined)
  } finally {
    releaseFetch?.()
    if (disposeB) await disposeB()
    if (disposeA) await disposeA()
    b.restore()
    a.restore()
  }
})

test("a human rename after a dispatcher preset title stays protected from idle updates", async () => {
  const started = 1_798_270_924_743
  const sessionID = "ses_dispatch_human"
  const preset = "Sourcewright 2B 三层CSS合并与视觉修复"
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: preset,
        location: LOCATION,
        time: { created: started, updated: started },
      },
    ],
    events: [
      { type: "session.created", location: LOCATION, data: { sessionID, title: preset } },
      { type: "session.renamed", location: LOCATION, data: { sessionID, title: preset } },
      { type: "session.renamed", location: LOCATION, data: { sessionID, title: "我的手动标题" } },
    ],
  })
  try {
    const dispose = await plugin.setup(harness.ctx)
    assert.equal(typeof dispose, "function")
    const stateKey = `auto-title:v1:${sessionID}`
    await waitFor(() => {
      const state = harness.storage.get(stateKey) as Record<string, unknown> | undefined
      return state?.manual === true && state.presetTitle === undefined
    }, "manual protection state")

    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(harness.fetchCalls, 0)
    assert.equal(harness.updateCalls.length, 0)
    assert.equal(harness.sessions.get(sessionID)?.title, "我的手动标题")
    if (typeof dispose === "function") await dispose()
  } finally {
    harness.restore()
  }
})

test("experimental.idle hook rejection is logged but never blocks the title hook or RPC startup", async () => {
  const harness = createHarness({ sessions: [], hookFailures: ["experimental.idle"] })
  const logged: string[] = []
  const originalError = console.error
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "))
  }
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
  } finally {
    console.error = originalError
  }
  try {
    assert.equal(typeof dispose, "function")
    // The main title hook was registered before the experimental one and survived.
    assert.equal(typeof harness.hooks.get("title"), "function")
    assert.equal(harness.hooks.has("experimental.idle"), false)
    // RPC registration happens after the experimental hook and still completed.
    assert.equal(typeof harness.rpcHandlers.get("getConfig"), "function")
    assert.equal(typeof harness.rpcHandlers.get("setApiKey"), "function")
    const config = (await harness.rpcHandlers.get("getConfig")!({})) as { options: { mode: string }; saved: boolean }
    assert.equal(config.options.mode, "custom")
    assert.equal(config.saved, false)
    assert.ok(
      logged.some((line) => line.includes("experimental.idle") && line.includes("host rejected experimental.idle")),
      `expected an error log, got: ${JSON.stringify(logged)}`,
    )
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("auto-title server setApiKey enforces 2560 UTF-8 bytes with Buffer.byteLength", async () => {
  const harness = createHarness({ sessions: [] })
  const originalEnvKey = process.env.OPENCODE_AUTO_TITLE_API_KEY
  delete process.env.OPENCODE_AUTO_TITLE_API_KEY
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const setApiKey = harness.rpcHandlers.get("setApiKey")!
    // ASCII boundary.
    assert.deepEqual(await setApiKey({ apiKey: "a".repeat(2560) }), { apiKeySet: true })
    await assert.rejects(async () => setApiKey({ apiKey: "a".repeat(2561) }), /API Key 格式无效/)
    // Three-byte BMP: .length 853/854 is far below 2560, but byte counts are 2559/2562.
    assert.equal("密".repeat(853).length, 853)
    assert.deepEqual(await setApiKey({ apiKey: "密".repeat(853) }), { apiKeySet: true })
    await assert.rejects(async () => setApiKey({ apiKey: "密".repeat(854) }), /API Key 格式无效/)
    // Four-byte emoji: .length 1280/1282, byte counts 2560/2564.
    assert.equal("😀".repeat(640).length, 1280)
    assert.deepEqual(await setApiKey({ apiKey: "😀".repeat(640) }), { apiKeySet: true })
    await assert.rejects(async () => setApiKey({ apiKey: "😀".repeat(641) }), /API Key 格式无效/)
    await assert.rejects(async () => setApiKey({ apiKey: "a".repeat(2559) + "é" }), /API Key 格式无效/)
    // Rejected values must not replace the previously accepted runtime key.
    const config = (await harness.rpcHandlers.get("getConfig")!({})) as { apiKeySet: boolean }
    assert.equal(config.apiKeySet, true)
    await setApiKey({ apiKey: "" })
    const cleared = (await harness.rpcHandlers.get("getConfig")!({})) as { apiKeySet: boolean }
    assert.equal(cleared.apiKeySet, false)
  } finally {
    if (originalEnvKey === undefined) delete process.env.OPENCODE_AUTO_TITLE_API_KEY
    else process.env.OPENCODE_AUTO_TITLE_API_KEY = originalEnvKey
    if (dispose) await dispose()
    harness.restore()
  }
})

test("runtime API key set from one workspace authenticates custom titles in every workspace", async () => {
  const locA = { directory: "/tmp/workspace-a", workspaceID: null }
  const locB = { directory: "/tmp/workspace-b", workspaceID: null }
  const sessionID = "ses_other_workspace"
  const a = createHarness({ sessions: [], location: locA })
  const b = createHarness({
    sessions: [{ id: sessionID, title: "", location: locB, time: { created: 1_798_334_000_000, updated: 1_798_334_000_000 } }],
    location: locB,
  })
  const originalEnvKey = process.env.OPENCODE_AUTO_TITLE_API_KEY
  delete process.env.OPENCODE_AUTO_TITLE_API_KEY
  let disposeA: (() => Promise<void>) | undefined
  let disposeB: (() => Promise<void>) | undefined
  try {
    disposeA = (await plugin.setup(a.ctx)) as () => Promise<void>
    disposeB = (await plugin.setup(b.ctx)) as () => Promise<void>
    const setKeyA = a.rpcHandlers.get("setApiKey")!
    const configB = a.rpcHandlers.get("getConfig")!
    await setKeyA({ apiKey: "" })
    assert.deepEqual(await setKeyA({ apiKey: "shared-workspace-key" }), { apiKeySet: true })

    const seenFromB = (await b.rpcHandlers.get("getConfig")!({})) as { apiKeySet: boolean }
    assert.equal(seenFromB.apiKeySet, true)
    assert.equal(((await configB({})) as { apiKeySet: boolean }).apiKeySet, true)

    const idleB = b.hooks.get("experimental.idle")
    assert.ok(idleB)
    idleB({ sessionID, background: [] })
    await waitFor(() => b.sessions.get(sessionID)?.title === "💻 Sourcewright｜文档与源码引擎修复", "cross-workspace custom title")
    assert.equal(b.fetchCalls, 1)
    assert.equal(b.requestHeaders[0]?.authorization, "Bearer shared-workspace-key")

    await setKeyA({ apiKey: "" })
    assert.equal(((await b.rpcHandlers.get("getConfig")!({})) as { apiKeySet: boolean }).apiKeySet, false)
  } finally {
    if (a.rpcHandlers.get("setApiKey")) {
      await Promise.resolve(a.rpcHandlers.get("setApiKey")!({ apiKey: "" })).catch(() => undefined)
    }
    if (originalEnvKey === undefined) delete process.env.OPENCODE_AUTO_TITLE_API_KEY
    else process.env.OPENCODE_AUTO_TITLE_API_KEY = originalEnvKey
    if (disposeB) await disposeB()
    if (disposeA) await disposeA()
    b.restore()
    a.restore()
  }
})

test("untouched manual markers from older versions heal for preset sessions at idle", async () => {
  const started = 1_798_270_924_743
  const sessionID = "ses_dispatch_legacy"
  const preset = "Sourcewright 1B 安全并发与跨平台CI治理"
  const autoTitle = "💻 Sourcewright｜安全并发与CI治理"
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: preset,
        location: LOCATION,
        time: { created: started, updated: started + 1_000 },
      },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        manual: true,
        createdAt: started + 7,
        updatedAt: started + 7,
      },
    },
    fetchedTitles: [autoTitle],
  })
  try {
    const dispose = await plugin.setup(harness.ctx)
    assert.equal(typeof dispose, "function")
    const idle = harness.hooks.get("experimental.idle")
    assert.ok(idle)
    idle({ sessionID, background: [] })

    await waitFor(() => harness.sessions.get(sessionID)?.title === autoTitle, "healed session title")
    assert.equal(harness.fetchCalls, 1)
    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.manual, false)
    assert.equal(state.autoTitle, autoTitle)
    assert.equal(state.presetTitle, undefined)
    if (typeof dispose === "function") await dispose()
  } finally {
    harness.restore()
  }
})

test("legacy normalized auto titles are repaired without touching manual titles", async () => {
  const started = 1_798_334_000_000
  const sessionID = "ses_legacy_normalized"
  const rawNative = "sw-license offline issuance CLI"
  const oldNormalized = "💬 sw-license offline issuance…"
  const improved = "💻 sw-license｜Offline Issuance"
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: oldNormalized,
        location: LOCATION,
        time: { created: started, updated: started + 1_000 },
      },
    ],
    stored: {
      [`auto-title:v1:${sessionID}`]: {
        autoTitle: oldNormalized,
        manual: false,
        lastUserCount: 1,
        createdAt: started + 5,
        updatedAt: started + 5,
      },
      "decisions:v1": [
        {
          id: "legacy1",
          time: started + 5,
          sessionID,
          previousTitle: rawNative,
          title: oldNormalized,
          action: "renamed",
          mode: "local",
          model: "",
          reason: "规范化原生标题 · 修正格式",
        },
      ],
    },
  })
  try {
    const dispose = await plugin.setup(harness.ctx)
    assert.equal(typeof dispose, "function")
    await waitFor(() => harness.sessions.get(sessionID)?.title === improved, "repaired legacy auto title")
    const state = harness.storage.get(`auto-title:v1:${sessionID}`) as Record<string, unknown>
    assert.equal(state.autoTitle, improved)
    assert.equal(state.manual, false)
    const decisions = harness.storage.get("decisions:v1") as Array<Record<string, unknown>>
    assert.equal(decisions[0]?.reason, "修正旧版规范化标题 · 精简重排")
    assert.equal(decisions[0]?.previousTitle, oldNormalized)
    assert.equal(decisions[0]?.title, improved)
    assert.equal(harness.fetchCalls, 0)
    if (typeof dispose === "function") await dispose()
  } finally {
    harness.restore()
  }
})

test("setup keeps hooks alive when storage, location, events, and RPC are all unavailable", async () => {
  const harness = createHarness({ sessions: [] })
  delete harness.ctx.storage
  delete harness.ctx.location
  delete harness.ctx.event
  delete harness.ctx.rpc
  const logged: string[] = []
  const originalError = console.error
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "))
  }
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
  } finally {
    console.error = originalError
  }
  try {
    assert.equal(typeof dispose, "function")
    assert.equal(typeof harness.hooks.get("title"), "function")
    assert.equal(typeof harness.hooks.get("experimental.idle"), "function")
    assert.equal(harness.rpcHandlers.size, 0)
    assert.ok(logged.some((line) => line.includes("in-memory settings")))
    assert.ok(logged.some((line) => line.includes("host location is unavailable")))
    assert.ok(logged.some((line) => line.includes("event.subscribe is unavailable")))
    assert.ok(logged.some((line) => line.includes("rpc.register is unavailable")))
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("a host without session.hook still starts RPC storage and degrades each hook independently", async () => {
  const harness = createHarness({ sessions: [] })
  delete harness.ctx.session.hook
  const logged: string[] = []
  const originalError = console.error
  console.error = (...parts: unknown[]) => {
    logged.push(parts.map(String).join(" "))
  }
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
  } finally {
    console.error = originalError
  }
  try {
    assert.equal(typeof dispose, "function")
    assert.equal(harness.hooks.size, 0)
    const getConfig = harness.rpcHandlers.get("getConfig")
    assert.equal(typeof getConfig, "function")
    const config = (await getConfig!({})) as { saved: boolean; options: { mode: string } }
    assert.equal(config.saved, false)
    assert.equal(config.options.mode, "custom")
    const setApiKey = harness.rpcHandlers.get("setApiKey")
    assert.equal(typeof setApiKey, "function")
    assert.ok(logged.some((line) => line.includes("skipped title")))
    assert.ok(logged.some((line) => line.includes("skipped experimental.idle")))
    await setApiKey!({ apiKey: "" })
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})

test("title hook tolerates a host that drops the mutable system prompt array", async () => {
  const sessionID = "ses_changed_hook_shape"
  const harness = createHarness({
    sessions: [
      {
        id: sessionID,
        title: "新会话",
        location: LOCATION,
        time: { created: 1, updated: 1 },
      },
    ],
  })
  harness.ctx.options.mode = "local"
  let dispose: (() => Promise<void>) | undefined
  try {
    dispose = (await plugin.setup(harness.ctx)) as () => Promise<void>
    const titleHook = harness.hooks.get("title")
    assert.equal(typeof titleHook, "function")
    await titleHook!({ sessionID, result: undefined })
    await titleHook!({ sessionID, result: undefined, system: { changed: true } })
    assert.equal(harness.sessions.get(sessionID)?.title, "新会话")
    assert.equal(harness.fetchCalls, 0)
  } finally {
    if (dispose) await dispose()
    harness.restore()
  }
})
