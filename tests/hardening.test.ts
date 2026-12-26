import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import { canResyncKey, shouldSyncAfterRead, shouldUploadKeychainSecret } from "../gui/key-sync.ts"
import { utf8ByteLength } from "../gui/utf8.ts"

const guiSource = readFileSync(new URL("../gui/init.ts", import.meta.url), "utf8")
const utf8Source = readFileSync(new URL("../gui/utf8.ts", import.meta.url), "utf8")
const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  license?: string
  files?: string[]
}
const packageLock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as {
  packages?: Record<string, { license?: string }>
}

test("auto-title GUI UTF-8 counter matches Buffer.byteLength across single/multi-byte and surrogate boundaries", () => {
  assert.equal(utf8ByteLength(""), 0)
  assert.equal(utf8ByteLength("abc"), 3)
  assert.equal(utf8ByteLength("é"), 2)
  assert.equal(utf8ByteLength("密"), 3)
  assert.equal(utf8ByteLength("😀"), 4)
  assert.equal(utf8ByteLength("aé密😀"), 10)
  for (const sample of ["", "a", "é", "密", "😀", "aé密😀", "\u0000\u007f\u0080\u07ff\u0800\uffff"]) {
    assert.equal(utf8ByteLength(sample), Buffer.byteLength(sample, "utf8"), JSON.stringify(sample))
  }
  // Unpaired surrogates are encoded as U+FFFD (3 bytes), matching Buffer/TextEncoder.
  for (const sample of ["\ud800", "\udc00", "a\ud800b", "\ud800\ud800", "\udc00\ud800"]) {
    assert.equal(utf8ByteLength(sample), Buffer.byteLength(sample, "utf8"), JSON.stringify(sample))
  }

  // Official Secrets limit: 2560 UTF-8 bytes, not UTF-16 code units.
  assert.equal(utf8ByteLength("a".repeat(2560)), 2560)
  assert.equal(utf8ByteLength("密".repeat(853)), 2559)
  assert.equal(utf8ByteLength("密".repeat(854)), 2562)
  assert.equal(utf8ByteLength("😀".repeat(640)), 2560)
  assert.equal(utf8ByteLength("😀".repeat(641)), 2564)
  assert.equal(utf8ByteLength("a".repeat(2559) + "é"), 2561)
  // The GUI sandbox has no Node Buffer: enforce the pure-JS implementation and its call site.
  assert.doesNotMatch(utf8Source, /\bBuffer\s*\./)
  assert.doesNotMatch(guiSource, /\bBuffer\s*\./)
  assert.match(guiSource, /utf8ByteLength\(typedKey\)\s*>\s*API_KEY_MAX_LENGTH/)
  assert.doesNotMatch(guiSource, /typedKey\.length\s*>\s*API_KEY_MAX_LENGTH/)
})

test("auto-title reconnect/on-demand key sync policy never replays an empty or non-keychain secret", () => {
  assert.equal(canResyncKey(true, "cached-secret", true), true)
  assert.equal(canResyncKey(false, "cached-secret", true), false)
  assert.equal(canResyncKey(true, "", true), false)
  assert.equal(canResyncKey(true, "cached-secret", false), false)

  // getConfig returned apiKeySet === false while this GUI still caches the keychain key.
  assert.equal(shouldSyncAfterRead(false, true, "cached-secret"), true)
  assert.equal(shouldSyncAfterRead(true, true, "cached-secret"), false)
  assert.equal(shouldSyncAfterRead(false, false, "cached-secret"), false)
  assert.equal(shouldSyncAfterRead(false, true, ""), false)

  // Re-reading the same keychain value in one GUI lifetime must not blind-resend it.
  assert.equal(shouldUploadKeychainSecret(false, "", "first-secret"), true)
  assert.equal(shouldUploadKeychainSecret(true, "cached-secret", "cached-secret"), false)
  assert.equal(shouldUploadKeychainSecret(true, "cached-secret", "rotated-secret"), true)
  assert.equal(shouldUploadKeychainSecret(false, "cached-secret", "cached-secret"), true)
  assert.equal(shouldUploadKeychainSecret(true, "cached-secret", ""), true)
})

test("auto-title GUI removes the per-second key heartbeat and uses reconnect plus on-demand sync", () => {
  assert.doesNotMatch(guiSource, /\bsetInterval\s*\(/)
  assert.match(guiSource, /\bvoid resyncKey\(\)/)
  assert.match(guiSource, /\bconst resyncKey = \(\): Promise<void> =>/)
  assert.match(guiSource, /resyncInFlight/)
  assert.match(guiSource, /if \(shouldSyncAfterRead\(serverKeySet, keychainKeySet, cachedApiKey\)\) await resyncKey\(\)/)
  assert.match(guiSource, /shouldUploadKeychainSecret\(keychainKeySet, cachedApiKey, key\)/)
  // getConfig applies the keychain/on-demand recovery before the page reports ready.
  assert.ok(guiSource.indexOf("shouldSyncAfterRead(serverKeySet") < guiSource.indexOf('status = "ready"'))
  // No obsolete timer cleanup remains.
  assert.doesNotMatch(guiSource, /clearInterval\(keyHeartbeat\)/)
})

test("auto-title package metadata declares MIT and ships the LICENSE file", () => {
  assert.equal(packageJson.license, "MIT")
  assert.ok(Array.isArray(packageJson.files))
  assert.ok(packageJson.files?.includes("LICENSE"))
  assert.equal(packageLock.packages?.[""]?.license, "MIT")
  const licensePath = new URL("../LICENSE", import.meta.url)
  assert.equal(existsSync(licensePath), true)
  assert.match(readFileSync(licensePath, "utf8"), /MIT License/)
})
