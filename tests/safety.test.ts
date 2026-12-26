import assert from "node:assert/strict"
import { test } from "node:test"

import { redactSensitiveText } from "../src/lib.ts"

test("redacts configured credentials and common auth echoes while keeping diagnostics useful", () => {
  const raw = 'HTTP 401: {"error":{"message":"rejected echo-key-123 Authorization: Bearer fake-bearer-456 api_key=other-secret"}}'
  const redacted = redactSensitiveText(raw, ["echo-key-123"])
  assert.ok(!redacted.includes("echo-key-123"))
  assert.ok(!redacted.includes("fake-bearer-456"))
  assert.ok(!redacted.includes("other-secret"))
  assert.match(redacted, /HTTP 401/)
  assert.match(redacted, /\[REDACTED\]/)
  assert.equal(redactSensitiveText("echo-key-123 and echo-key-123", ["echo-key-123"]), "[REDACTED] and [REDACTED]")
  assert.equal(redactSensitiveText("HTTP 503 upstream timeout", ["echo-key-123"]), "HTTP 503 upstream timeout")
})
