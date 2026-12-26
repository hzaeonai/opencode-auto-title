import assert from "node:assert/strict"
import test from "node:test"
import {
  emptyUsageStore,
  estimateModelUsage,
  estimateTokens,
  localDateKey,
  normalizeUsageStore,
  recordUsage,
  summarizeUsage,
} from "../src/usage.ts"

const day = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime()

test("auto-title usage ranges aggregate local calendar days and lifetime totals", () => {
  let store = emptyUsageStore()
  store = recordUsage(store, { at: day(2026, 11, 1), ok: true, usage: { inputTokens: 100, outputTokens: 20, estimated: false } })
  store = recordUsage(store, { at: day(2026, 11, 20), ok: true, usage: { inputTokens: 50, outputTokens: 10, estimated: true } })
  store = recordUsage(store, { at: day(2026, 11, 26, 1), ok: true, usage: { inputTokens: 10, outputTokens: 5, estimated: false } })
  store = recordUsage(store, { at: day(2026, 11, 26, 23), ok: false })
  const now = day(2026, 11, 26, 23, 30)
  assert.deepEqual(summarizeUsage(store, "today", now), {
    range: "today",
    requests: 2,
    successes: 1,
    failures: 1,
    inputTokens: 10,
    outputTokens: 5,
    estimatedRequests: 0,
    totalTokens: 15,
    estimated: false,
  })
  assert.equal(summarizeUsage(store, "last7", now).requests, 3)
  assert.equal(summarizeUsage(store, "last7", now).totalTokens, 75)
  assert.equal(summarizeUsage(store, "last30", now).totalTokens, 195)
  const all = summarizeUsage(store, "all", now)
  assert.equal(all.requests, 4)
  assert.equal(all.failures, 1)
  assert.equal(all.estimated, true)
  assert.equal(summarizeUsage(store, "today", day(2026, 11, 27)).requests, 0)
})

test("auto-title usage normalization is lenient and keeps valid local-day keys only", () => {
  const parsed = normalizeUsageStore({
    version: 99,
    totals: { requests: 2.9, failures: -4, inputTokens: 100, outputTokens: 3 },
    days: { bad: { requests: 1 }, "2026-11-26": { successes: 3 } },
  })
  assert.equal(parsed.totals.requests, 2)
  assert.equal(parsed.totals.failures, 0)
  assert.equal(parsed.totals.inputTokens, 100)
  assert.equal(Object.hasOwn(parsed.days, "bad"), false)
  assert.equal(parsed.days["2026-11-26"]?.successes, 3)
  assert.equal(localDateKey(day(2026, 1, 2)), "2026-01-02")
})

test("auto-title token estimates are clearly marked and never claim provider usage", () => {
  assert.equal(estimateTokens(""), 0)
  assert.equal(estimateTokens("abcd"), 1)
  assert.equal(estimateTokens("登录失败"), 4)
  assert.deepEqual(estimateModelUsage("abcd", "登录失败"), { inputTokens: 1, outputTokens: 4, estimated: true })
})
