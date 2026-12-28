/**
 * Host capability detection and degradation helpers.
 *
 * OpenCode's plugin surface evolves between releases. Everything here is
 * duck-typed against the live host object: the 2.6.x shape is the fast path,
 * and a missing or changed optional capability degrades to a documented
 * fallback instead of aborting plugin setup.
 */

export interface HostCapabilities {
  storage: boolean
  sessionGet: boolean
  sessionContext: boolean
  sessionUpdate: boolean
  sessionList: boolean
  sessionHook: boolean
  eventSubscribe: boolean
  rpcRegister: boolean
  location: boolean
}

export interface Disposable {
  dispose: () => Promise<void> | void
}

export interface SafeStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove(key: string): Promise<void>
}

type AnyRecord = Record<string, any>

// Host services may be callable proxies (typeof "function") with methods on them,
// so "has properties" must include functions as well as plain objects.
const isRecord = (value: unknown): value is AnyRecord =>
  (typeof value === "object" || typeof value === "function") && value !== null

export function detectHostCapabilities(ctx: unknown): HostCapabilities {
  const root = isRecord(ctx) ? ctx : {}
  const session = isRecord(root.session) ? root.session : {}
  const event = isRecord(root.event) ? root.event : {}
  const rpc = isRecord(root.rpc) ? root.rpc : {}
  const storage = isRecord(root.storage) ? root.storage : {}
  const location = isRecord(root.location) ? root.location : undefined
  return {
    storage: ["get", "set", "remove"].every((name) => typeof storage[name] === "function"),
    sessionGet: typeof session.get === "function",
    sessionContext: typeof session.context === "function",
    sessionUpdate: typeof session.update === "function",
    sessionList: typeof session.list === "function",
    sessionHook: typeof session.hook === "function",
    eventSubscribe: typeof event.subscribe === "function",
    rpcRegister: typeof rpc.register === "function",
    location: Boolean(location && typeof location.directory === "string" && location.directory.length > 0),
  }
}

/**
 * Preserve the host storage verbatim when its complete API is present so
 * write failures still reach the caller's existing error handling. Only a
 * missing or half-installed storage API falls back to an in-memory map.
 */
export function createSafeStorage(raw: unknown): SafeStorage {
  const source = isRecord(raw) ? raw : {}
  const complete =
    typeof source.get === "function" &&
    typeof source.set === "function" &&
    typeof source.remove === "function"
  if (complete) {
    return {
      get: (key) => source.get(key),
      set: (key, value) => source.set(key, value),
      remove: (key) => source.remove(key),
    }
  }
  const fallback = new Map<string, unknown>()
  return {
    async get(key) {
      return fallback.get(key)
    },
    async set(key, value) {
      fallback.set(key, value)
    },
    async remove(key) {
      fallback.delete(key)
    },
  }
}

/** Never assume ctx.location exists; an empty directory matches no real session. */
export function resolveHostLocation(raw: unknown): { directory: string; workspaceID?: string | null } {
  const location = isRecord(raw) ? raw : {}
  const directory = typeof location.directory === "string" ? location.directory : ""
  const workspaceID =
    typeof location.workspaceID === "string" || location.workspaceID === null
      ? location.workspaceID
      : undefined
  return workspaceID === undefined ? { directory } : { directory, workspaceID }
}

function normalizeRegistration(raw: unknown): Disposable {
  if (typeof raw === "function") return { dispose: raw as Disposable["dispose"] }
  if (isRecord(raw) && typeof raw.dispose === "function") return raw as Disposable
  return { dispose: () => undefined }
}

/**
 * Register one hook if the host still exposes session.hook. A missing hook name
 * or a rejected registration only disables that hook; other hooks and RPC
 * startup continue.
 */
export async function registerHostHook(
  sessionApi: unknown,
  name: string,
  callback: (event: any) => unknown,
  onError?: (error: unknown) => void,
): Promise<Disposable | undefined> {
  if (!isRecord(sessionApi) || typeof sessionApi.hook !== "function") {
    onError?.(new Error(`host session.hook is unavailable; skipped ${name}`))
    return undefined
  }
  try {
    return normalizeRegistration(await sessionApi.hook(name, callback))
  } catch (error) {
    onError?.(error)
    return undefined
  }
}

/**
 * Register validated RPC handlers when the definition and host domain exist.
 * A renamed or removed RPC surface degrades to "no desktop RPC" rather than
 * rejecting setup.
 */
export async function registerHostRpc(
  rpcApi: unknown,
  definition: unknown,
  handlers: Record<string, (input: any, context?: any) => unknown>,
  onError?: (error: unknown) => void,
): Promise<Disposable | undefined> {
  if (definition === undefined || definition === null) {
    onError?.(new Error("host RPC contract is unavailable; skipped RPC registration"))
    return undefined
  }
  if (!isRecord(rpcApi) || typeof rpcApi.register !== "function") {
    onError?.(new Error("host rpc.register is unavailable; skipped RPC registration"))
    return undefined
  }
  try {
    return normalizeRegistration(await rpcApi.register(definition, handlers))
  } catch (error) {
    onError?.(error)
    return undefined
  }
}

/**
 * Build an Rpc definition without assuming the package keeps exporting a named
 * `Rpc` forever. Accepts a namespace object or a module default export; returns
 * undefined when no compatible define() is present.
 */
export function defineRpcCompat<D>(
  rpcRuntime: unknown,
  definition: D,
): D | undefined {
  const root = isRecord(rpcRuntime) ? rpcRuntime : {}
  const candidate =
    (isRecord(root.Rpc) ? root.Rpc : undefined) ??
    (isRecord(root.default) ? root.default : undefined) ??
    (typeof root.define === "function" ? root : undefined)
  const define = candidate?.define
  if (typeof define !== "function") return undefined
  try {
    return define.call(candidate, definition) as D
  } catch {
    return undefined
  }
}
