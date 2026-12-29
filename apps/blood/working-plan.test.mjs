import assert from "node:assert/strict"
import { test } from "node:test"

import { workingPlan } from "./working-plan.mjs"

function step(content, status = "in_progress", priority = "medium") {
  return { content, priority, status }
}

function page(...entries) {
  return { hasNewer: false, sessionPlan: { entries } }
}

test("the latest durable checklist counts every step and exposes only the active title", () => {
  const detail = page(
    step("Publish notes", "pending", "high"),
    step("Read the schema", "completed"),
    step("  Update  src/client_v2.js for CI/CD, C++ & .NET 8  ", "in_progress", "low"),
    step("Check the API", "completed")
  )
  detail.hasMore = true
  detail.nextBefore = "8"
  const original = structuredClone(detail)

  assert.deepEqual(workingPlan(detail), {
    completed: 2,
    total: 4,
    current: "Update src/client_v2.js for CI/CD, C++ & .NET 8"
  })
  assert.deepEqual(detail, original)
})

test("the first active item takes precedence, then the first pending item, regardless of priority", () => {
  const done = step("Read", "completed")
  const next = step("Verify", "pending")
  const first = step("Draft", "in_progress", "high")
  const second = step("Compare", "in_progress", "low")

  assert.deepEqual(workingPlan(page(next)), { completed: 0, total: 1, current: "Verify" })
  assert.deepEqual(workingPlan(page(done, next)), { completed: 1, total: 2, current: "Verify" })
  assert.deepEqual(workingPlan(page(first, done, second)), {
    completed: 1,
    total: 3,
    current: "Draft"
  })
  assert.equal(workingPlan(page(done)), undefined)
})

test("public technical prose keeps operators, field names, accents and emoji", () => {
  for (const current of [
    "Test OAuth 2.0 token refresh in Node.js",
    "Replace basic authentication with bearer tokens",
    "Update the build system and run static analysis",
    "Check sessionId parsing and hidden files on iOS/macOS",
    "Compare x < limit and y > 0 - rerun C# tests",
    "Fix Asian script input in the token editor",
    "Vérifier l’API 👩🏽‍💻 et les tests de Cafe\u0301",
    "修复缓存并验证结果"
  ]) {
    assert.deepEqual(workingPlan(page(step(current))), { completed: 0, total: 1, current })
  }
})

test("an earlier or nonpublic snapshot cannot supply a plan, nor can another field", () => {
  const detail = page(step("Read"))
  for (const input of [
    null,
    { session: detail, items: [{ planDocument: "Read" }], stateUpdates: [detail.sessionPlan] },
    { ...detail, hasNewer: true },
    { ...detail, hasNewer: null },
    { ...detail, partial: true },
    { ...detail, truncated: true },
    { ...detail, sessionPlanTruncated: true },
    { ...detail, meta: { isConfidential: true } },
    { ...detail, metadata: { visibility: "private" } },
    { ...detail, annotations: { audience: ["assistant"] } },
    { ...detail, channel: "analysis" }
  ]) {
    assert.equal(workingPlan(input), undefined)
  }
})

test("invalid plans or even one malformed sibling invalidate the counts", () => {
  const valid = step("Read")
  for (const sessionPlan of [null, [], {}, { entries: {} }, { entries: [] }, { steps: [valid] }]) {
    assert.equal(workingPlan({ sessionPlan }), undefined)
  }
  for (const invalid of [
    null,
    "Done",
    { status: "completed", content: "Done" },
    { priority: "low", status: "pending", step: "Next" },
    step("Read", "inProgress"),
    step("Read", "cancelled"),
    step("Verify", "pending", "urgent"),
    step({ text: "Finish" }),
    step("   "),
    { ...valid, id: "step-1" }
  ]) {
    assert.equal(workingPlan(page(valid, invalid)), undefined, JSON.stringify(invalid))
  }
})

test("hidden or incomplete data anywhere in the checklist vetoes the whole projection", () => {
  for (const field of [
    { hidden: true },
    { isSecret: true },
    { truncated: true },
    { contentResource: {} },
    { _meta: { private: true } },
    { annotations: { audience: ["assistant"] } }
  ]) {
    const detail = page(step("Read"))
    Object.assign(detail.sessionPlan, field)
    assert.equal(workingPlan(detail), undefined)
    const sibling = { ...step("Draft", "completed"), ...field }
    assert.equal(workingPlan(page(step("Read"), sibling)), undefined)
  }
})

test("only complete data records and dense arrays can contribute to a plan", () => {
  for (const edit of [
    (entries) => delete entries[0],
    (entries) => (entries.partial = true),
    (entries) => Object.setPrototypeOf(entries[0], { hidden: true }),
    (entries) => Object.defineProperty(entries[0], "private", { value: true }),
    (entries) => Object.defineProperty(entries[0], "content", { get: () => assert.fail("read") }),
    (entries) => Object.defineProperty(entries, "0", { get: () => assert.fail("read") })
  ]) {
    const detail = page(step("Read"), step("Verify", "pending"))
    edit(detail.sessionPlan.entries)
    assert.equal(workingPlan(detail), undefined)
  }
})

test("a public prefix cannot hide unsafe text, even beyond the display limit", () => {
  for (const content of [
    "Read <codevisor-event>internal</codevisor-event>",
    "Read &amp;lt; / CODEVISOR-quote&gt;",
    "Read ＜codevisor-quote＞",
    "Read &#x3c;codevisor-event",
    "Read ％253Ccodevisor-event",
    "Read <codev",
    "Read notes <",
    "Read <analysis>notes</analysis>",
    "Read [notes](target)",
    "Read **notes**",
    "Read notes…",
    "Check (response truncated)",
    "Check\u0000notes",
    "Check\u200bnotes",
    "Check\u202enotes",
    "Check\ud800notes",
    "Check\nnotes",
    "Check PRIVATE: notes",
    "Check SECRET material",
    "Check confidential material",
    "Check rawOutput: example",
    "Use ＡＰＩ＿ＫＥＹ＝example",
    "Use Bearer example",
    "Use Basic DEMO12345678",
    "Use ghp_example",
    "Open file:///tmp/example",
    "Inspect sessionId=example",
    "Inspect agentSessionId: example",
    "Inspect tool_call_id=example",
    "Inspect call_example",
    "Inspect turn-43",
    "1234567890",
    "Inspect 01234567-89ab-cdef-0123-456789abcdef",
    "Verify ".repeat(30) + "<codevisor-event>"
  ]) {
    assert.equal(workingPlan(page(step(content))), undefined, content)
  }
  const hidden = step("Read <codevisor-quote>", "pending")
  assert.equal(workingPlan(page(step("Check"), hidden)), undefined)
})

test("a title must fit intact by both extended graphemes and UTF-8 bytes", () => {
  const atGraphemes = "Review " + "e\u0301 ".repeat(56) + "👨‍👩‍👦"
  const atBytes = "Inspect " + "👩‍💻".repeat(45) + " sessions"
  for (const current of [atGraphemes, atBytes]) {
    assert.deepEqual(workingPlan(page(step(current))), { completed: 0, total: 1, current })
    const oversized = page(step(current + "!"))
    assert.deepEqual(workingPlan(oversized), { completed: 0, total: 1, current: "" })
  }
})

test("entry count and source budgets reject excess work without returning partial counts", () => {
  const many = Array.from({ length: 63 }, () => step("Read", "completed"))
  const next = step("Review")
  const atLimit = page(...many, next)
  assert.deepEqual(workingPlan(atLimit), { completed: 63, total: 64, current: "Review" })
  assert.equal(workingPlan(page(...many, next, next)), undefined)

  const full = "測 ".repeat(1024)
  const entries = Array.from({ length: 8 }, () => step(full, "pending"))
  assert.deepEqual(workingPlan(page(...entries)), { completed: 0, total: 8, current: "" })
  assert.equal(workingPlan(page(...entries, next)), undefined)
  assert.equal(workingPlan(page(step(full + "!"))), undefined)
})
