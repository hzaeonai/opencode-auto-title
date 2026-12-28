import assert from "node:assert/strict"
import { test } from "node:test"

import {
  createSafeStorage,
  defineRpcCompat,
  detectHostCapabilities,
  registerHostHook,
  registerHostRpc,
  resolveHostLocation,
} from "../src/compat.ts"
import { resolveWindowContract } from "../gui/compat.ts"

test("capability probe distinguishes a complete 2.6 host from a stripped future host", () => {
  const storage = { get: async () => undefined, set: async () => undefined, remove: async () => undefined }
  const full = detectHostCapabilities({
    location: { directory: "/tmp/project", workspaceID: null },
    storage,
    session: { get() {}, context() {}, update() {}, list() {}, hook() {} },
    event: { subscribe() {} },
    rpc: { register() {} },
  })
  assert.deepEqual(Object.values(full), Array(9).fill(true))

  const stripped = detectHostCapabilities({})
  assert.deepEqual(Object.values(stripped), Array(9).fill(false))
  assert.deepEqual(detectHostCapabilities(null), stripped)
  assert.equal(detectHostCapabilities({ storage: { get() {} } }).storage, false)
  assert.equal(detectHostCapabilities({ location: { directory: "" } }).location, false)

  // Real OpenCode domains are callable proxies: methods live on a function object.
  const callable = Object.assign(() => undefined, {
    get() {},
    context() {},
    update() {},
    list() {},
    hook() {},
  })
  const proxyHost = Object.assign(() => undefined, {
    location: { directory: "/tmp/project" },
    storage: Object.assign(() => undefined, storage),
    session: callable,
    event: Object.assign(() => undefined, { subscribe() {} }),
    rpc: Object.assign(() => undefined, { register() {} }),
  })
  assert.deepEqual(Object.values(detectHostCapabilities(proxyHost)), Array(9).fill(true))
})

test("safe storage keeps host error propagation when complete and falls back to memory otherwise", async () => {
  const broken = {
    async get() {
      throw new Error("disk offline")
    },
    async set() {
      throw new Error("read only")
    },
    async remove() {
      throw new Error("read only")
    },
  }
  const preserved = createSafeStorage(broken)
  await assert.rejects(() => preserved.get("k"), /disk offline/)
  await assert.rejects(() => preserved.set("k", 1), /read only/)

  for (const incomplete of [undefined, {}, { get: async () => 1, set: async () => undefined }]) {
    const fallback = createSafeStorage(incomplete)
    assert.equal(await fallback.get("settings:v2"), undefined)
    await fallback.set("settings:v2", { mode: "local" })
    assert.deepEqual(await fallback.get("settings:v2"), { mode: "local" })
    await fallback.remove("settings:v2")
    assert.equal(await fallback.get("settings:v2"), undefined)
  }
})

test("location resolver never throws on missing or malformed host values", () => {
  assert.deepEqual(resolveHostLocation({ directory: "/w", workspaceID: "ws_1" }), { directory: "/w", workspaceID: "ws_1" })
  assert.deepEqual(resolveHostLocation({ directory: "/w", workspaceID: null }), { directory: "/w", workspaceID: null })
  assert.deepEqual(resolveHostLocation({ directory: "/w" }), { directory: "/w" })
  assert.deepEqual(resolveHostLocation({ directory: 42 }), { directory: "" })
  assert.deepEqual(resolveHostLocation(undefined), { directory: "" })
})

test("hook registration degrades per hook and normalizes both disposable shapes", async () => {
  const errors: unknown[] = []
  const missing = await registerHostHook({}, "title", () => undefined, (error) => errors.push(error))
  assert.equal(missing, undefined)
  assert.match(String(errors[0]), /session\.hook is unavailable; skipped title/)

  const rejected = await registerHostHook(
    { hook: async () => Promise.reject(new Error("unknown hook")) },
    "experimental.idle",
    () => undefined,
    (error) => errors.push(error),
  )
  assert.equal(rejected, undefined)
  assert.match(String(errors[1]), /unknown hook/)

  let disposed = 0
  const fnDisposable = await registerHostHook(
    { hook: async (_name: string, callback: (event: unknown) => void) => callback({ ok: true }) },
    "title",
    () => undefined,
  )
  assert.equal(typeof fnDisposable?.dispose, "function")
  await fnDisposable?.dispose()
  assert.equal(disposed, 0)

  const objectDisposable = await registerHostHook(
    { hook: async () => ({ dispose: async () => void (disposed += 1) }) },
    "title",
    () => undefined,
  )
  await objectDisposable?.dispose()
  assert.equal(disposed, 1)

  const oddShape = await registerHostHook({ hook: async () => undefined }, "title", () => undefined)
  assert.equal(typeof oddShape?.dispose, "function")
  await oddShape?.dispose()
})

test("RPC registration degrades to no RPC when definition or host domain is missing", async () => {
  const errors: unknown[] = []
  const onError = (error: unknown) => errors.push(error)
  let called = false
  const handlers = { ping: () => "pong" }

  assert.equal(await registerHostRpc({ register: async () => { called = true } }, undefined, handlers, onError), undefined)
  assert.equal(await registerHostRpc(undefined, { id: "x" }, handlers, onError), undefined)
  assert.equal(
    await registerHostRpc({ register: async () => Promise.reject(new Error("rpc removed")) }, { id: "x" }, handlers, onError),
    undefined,
  )
  assert.equal(called, false)
  assert.match(String(errors[0]), /RPC contract is unavailable/)
  assert.match(String(errors[1]), /rpc\.register is unavailable/)
  assert.match(String(errors[2]), /rpc removed/)

  let disposed = false
  let capturedHandlers: unknown
  const registration = await registerHostRpc(
    {
      register: async (_definition: unknown, registered: unknown) => {
        capturedHandlers = registered
        return () => {
          disposed = true
        }
      },
    },
    { id: "x" },
    handlers,
  )
  assert.equal(capturedHandlers, handlers)
  await registration?.dispose()
  assert.equal(disposed, true)
})

test("RPC definition builder accepts current namespace, legacy default export, and direct define", () => {
  const calls: Array<{ receiver: unknown; definition: unknown }> = []
  const definition = { id: "opencode-auto-title", methods: {}, events: {} }
  const current = {
    Rpc: {
      define(value: unknown) {
        calls.push({ receiver: this, definition: value })
        return { wrapped: value }
      },
    },
  }
  assert.deepEqual(defineRpcCompat(current, definition), { wrapped: definition })
  assert.equal(calls[0].receiver, current.Rpc)

  const legacyDefault = {
    default: {
      define(value: unknown) {
        calls.push({ receiver: this, definition: value })
        return value
      },
    },
  }
  assert.deepEqual(defineRpcCompat(legacyDefault, definition), definition)
  assert.equal(calls[1].receiver, legacyDefault.default)

  const direct = {
    define(value: unknown) {
      calls.push({ receiver: this, definition: value })
      return value
    },
  }
  assert.deepEqual(defineRpcCompat(direct, definition), definition)
  assert.equal(calls[2].receiver, direct)

  assert.equal(defineRpcCompat(undefined, definition), undefined)
  assert.equal(defineRpcCompat({ Rpc: {} }, definition), undefined)
  assert.equal(defineRpcCompat({ Rpc: { define: "not-a-function" } }, definition), undefined)
  const throwing = {
    Rpc: {
      define() {
        throw new Error("reserved error name")
      },
    },
  }
  assert.equal(defineRpcCompat(throwing, definition), undefined)
})

test("GUI contract probe passes current shape and disables UI with an itemized mismatch", () => {
  const spec = {
    primitives: ["GetService", "AddSlot"],
    services: { Server: ["IsLive", "Connected.Connect"], Toast: ["Error"] },
  }
  const services: Record<string, any> = {
    Server: { IsLive: () => true, Connected: { Connect: () => () => {} } },
    Toast: { Error: () => {} },
  }
  const ctx = {
    GetService(name: string) {
      return services[name]
    },
    AddSlot() {},
  }
  const pass = resolveWindowContract(ctx, spec)
  assert.equal(pass.ok, true)
  assert.equal(pass.ok && pass.services.Server, services.Server)

  const missing = resolveWindowContract(
    {
      GetService(name: string) {
        if (name === "Toast") throw new Error("capability denied")
        return { IsLive: () => true, Connected: {} }
      },
    },
    spec,
  )
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.ok(missing.missing.includes("AddSlot"))
    assert.ok(missing.missing.includes("Server.Connected.Connect"))
    assert.ok(missing.missing.includes("GetService(Toast)"))
    assert.ok(!missing.missing.includes("Server.IsLive"))
  }
  assert.deepEqual(resolveWindowContract(undefined, spec), { ok: false, missing: ["window context"] })
})
