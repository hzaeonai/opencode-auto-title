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
}) {
  const location = input.location ?? LOCATION
  const storage = new Map<string, unknown>(Object.entries(input.stored ?? {}).map(([key, value]) => [key, clone(value)]))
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
      custom: { url: "https://model.example/v1", model: "test-model", reasoningEffort: "off" },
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
        return [
          { type: "user", text: "完成 Sourcewright 1A 的文档与源码引擎修复，并补充验证。" },
          { type: "assistant", content: [{ type: "text", text: "已完成文档与源码引擎修复。" }] },
        ]
      },
      update: async ({ sessionID, title }: { sessionID: string; title: string }) => {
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
  globalThis.fetch = (async (_url: unknown, init?: { body?: string; headers?: Record<string, string> }) => {
    fetchCalls += 1
    requestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
    requestHeaders.push({ ...(init?.headers ?? {}) })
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
