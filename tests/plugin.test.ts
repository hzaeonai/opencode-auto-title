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
}) {
  const storage = new Map<string, unknown>(Object.entries(input.stored ?? {}).map(([key, value]) => [key, clone(value)]))
  const sessions = new Map(input.sessions.map((session) => [session.id, session]))
  const hooks = new Map<string, (event: any) => unknown>()
  const updateCalls: Array<{ sessionID: string; title: string }> = []
  const requestBodies: Array<Record<string, unknown>> = []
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
    location: LOCATION,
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
      register: async () => ({ dispose: async () => {} }),
    },
  }

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    fetchCalls += 1
    requestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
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
    updateCalls,
    requestBodies,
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
