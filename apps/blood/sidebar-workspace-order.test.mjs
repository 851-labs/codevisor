import assert from "node:assert/strict"
import { test } from "node:test"

import { isWorkspacePosition } from "./sidebar-positions.mjs"
import { workspaceOrderChange } from "./sidebar-workspace-order.mjs"

const first = "00000000-0000-0000-0000-000000000001"
const second = "00000000-0000-0000-0000-000000000002"
const third = "00000000-0000-0000-0000-000000000003"
const low = "4000000000008"
const high = "8000000000008"
const last = "c000000000008"
const middle = "68000000000000000000000000000000038"

function row(id, sidebarPosition, fields) {
  return {
    id,
    serverId: "local",
    projectId: "project",
    isArchived: false,
    createdAt: "1970-01-01T00:00:00Z",
    sidebarPosition,
    ...fields
  }
}

function move(workspace, action, anchor) {
  return { workspace, action, anchor }
}

test("a move uses the destination neighbors across projects and the source revision", () => {
  const navigation = {
    eventCursor: 100,
    workspaces: [
      row(third, last, { sidebarOrderRevision: 7 }),
      row("outside", "7000000000008"),
      row(second, high, { projectId: "other", sidebarOrderRevision: 19 }),
      row(first, low),
      row("archived", "5000000000008", { isArchived: true })
    ]
  }
  const ids = [first, second, third]
  const request = move(third, "before", second)
  const original = structuredClone({ navigation, ids, request })

  assert.deepEqual(workspaceOrderChange(navigation, ids, request), {
    position: middle,
    expectedRevision: 7
  })
  assert.deepEqual({ navigation, ids, request }, original)
})

test("moving down removes the source before finding the slot after the anchor", () => {
  const navigation = {
    workspaces: [row(third, "2000000000008"), row(first, low), row(second, high)]
  }
  const change = workspaceOrderChange(
    navigation,
    [third, first, second],
    move(third, "after", first)
  )
  assert.deepEqual(change, { position: middle, expectedRevision: 1 })
})

test("a cross-section drop uses initial positions and the same edge and midpoint keys as Swift", () => {
  const navigation = {
    workspaces: [
      row(first, undefined, { createdAt: "1970-01-01T00:00:00.200Z" }),
      row(second, "invalid", { createdAt: "1970-01-01T01:00:00.100+01:00" }),
      row(third, undefined, { sidebarOrderRevision: 0 })
    ]
  }
  for (const [action, anchor, position] of [
    ["before", first, "ffffffffff3748000000000000000000000000000000038"],
    ["after", first, "ffffffffff68000000000000000000000000000000038"],
    ["after", second, "ffffffffffc8000000000000000000000000000000038"]
  ]) {
    const change = workspaceOrderChange(navigation, [first, second], move(third, action, anchor))
    assert.deepEqual(change, { position, expectedRevision: 1 })
  }
})

test("adjacent drops and a cross-section move with the same computed position need no PATCH", () => {
  const navigation = { workspaces: [row(first, low), row(third, middle), row(second, high)] }
  const ids = [first, third, second]
  assert.equal(workspaceOrderChange(navigation, ids, move(third, "after", first)), undefined)
  assert.equal(workspaceOrderChange(navigation, ids, move(first, "before", third)), undefined)
  const incoming = move(third, "before", second)
  assert.equal(workspaceOrderChange(navigation, [first, second], incoming), undefined)
})

test("equal positions allow adjacent no-ops and moves past the tie but cannot be split", () => {
  const navigation = { workspaces: [row(second, low), row(first, low), row(third, last)] }
  const ids = [first, second, third]
  assert.equal(workspaceOrderChange(navigation, ids, move(second, "after", first)), undefined)
  assert.throws(() => workspaceOrderChange(navigation, ids, move(third, "after", first)), /room/)

  const change = workspaceOrderChange(navigation, ids, move(second, "before", first))
  assert.ok(isWorkspacePosition(change.position) && change.position < low)
  assert.throws(() =>
    workspaceOrderChange(navigation, [second, first], move(third, "before", second))
  )
})

test("server ID breaks a position tie before workspace ID", () => {
  const navigation = {
    workspaces: [row(first, low, { serverId: "remote" }), row(second, low), row(third, last)]
  }
  const ids = [second, first, third]
  const change = workspaceOrderChange(navigation, ids, move(third, "before", second))
  assert.ok(isWorkspacePosition(change.position) && change.position < low)
})

test("legacy workspace IDs must still produce a server-valid position", () => {
  const navigation = {
    workspaces: [row(first, low), row(second, high), row("old-workspace", last), row("x", last)]
  }
  const ids = [first, second]
  const request = move("old-workspace", "before", second)
  assert.deepEqual(workspaceOrderChange(navigation, ids, request), {
    position: "696f6c642d776f726b73706163658",
    expectedRevision: 1
  })
  assert.throws(() => workspaceOrderChange(navigation, ids, move("x", "before", second)), /room/)
})

test("exhausted gaps and oversized results never turn into a write", () => {
  const request = move(third, "after", first)
  const navigation = { workspaces: [row(first, "f".repeat(1000)), row(third, low)] }
  assert.throws(() => workspaceOrderChange(navigation, [first], request), /room/)

  const long = "w".repeat(128)
  const dense = { workspaces: [row(first, "f".repeat(900)), row(long, low)] }
  assert.throws(() => workspaceOrderChange(dense, [first], move(long, "after", first)), /room/)
})

test("malformed moves cannot become an insertion at an implicit end", () => {
  const navigation = { workspaces: [row(first, low), row(second, high), row(third, last)] }
  for (const request of [
    null,
    {},
    move(third, "assign", first),
    move(third, "before", undefined),
    move(third, "before", "missing"),
    move(first, "after", first),
    move(first, "after", third),
    move("missing", "after", first),
    move(1, "after", second)
  ]) {
    assert.throws(() => workspaceOrderChange(navigation, [first, second], request))
  }
})

test("missing, repeated and out-of-order destination rows fail even on an adjacent drop", () => {
  const navigation = { workspaces: [row(first, low), row(second, high), row(third, last)] }
  const request = move(first, "before", second)
  for (const ids of [
    null,
    second,
    [],
    [first, second, second],
    [first, second, "missing"],
    [first, second, null],
    [third, first, second]
  ]) {
    assert.throws(() => workspaceOrderChange(navigation, ids, request))
  }
})

test("the source and destination rows must resolve to unique active identities", () => {
  const source = row("source", last)
  const anchor = row("anchor", low)
  const request = move(source.id, "before", anchor.id)
  for (const workspaces of [
    undefined,
    [source],
    [anchor],
    [source, anchor, { ...source }],
    [source, anchor, { ...anchor, id: "ANCHOR" }],
    [source, { ...anchor, isArchived: true }],
    [{ ...source, archivedAt: source.createdAt }, anchor]
  ]) {
    assert.throws(() => workspaceOrderChange({ workspaces }, [anchor.id], request))
  }
})

test("naming both case variants cannot turn one identity into two workspaces", () => {
  const navigation = { workspaces: [row("source", low), row("SOURCE", high), row(third, last)] }
  const incoming = move("source", "after", "SOURCE")
  assert.throws(() => workspaceOrderChange(navigation, ["SOURCE"], incoming), /Ambiguous/)
  const ids = ["source", "SOURCE", third]
  assert.throws(
    () => workspaceOrderChange(navigation, ids, move(third, "before", "source")),
    /Ambiguous/
  )
})

test("a missing rank needs a trustworthy timestamp and a supplied rank must be a string", () => {
  const request = move(third, "before", first)
  for (const fields of [
    { createdAt: undefined },
    { createdAt: "not a date" },
    { createdAt: "2026-02-30T12:00:00Z" },
    { createdAt: "2026-01-01T12:00:00" },
    { sidebarPosition: [low] }
  ]) {
    const navigation = { workspaces: [row(first, undefined, fields), row(third, last)] }
    assert.throws(() => workspaceOrderChange(navigation, [first], request))
  }
})

test("unsafe source revisions are never coerced or replaced by the anchor revision", () => {
  const request = move(third, "before", first)
  for (const sidebarOrderRevision of [null, "2", -1, 1.5, NaN, Infinity, 2 ** 53]) {
    const workspaces = [
      row(first, low, { sidebarOrderRevision: 8 }),
      row(third, last, { sidebarOrderRevision })
    ]
    assert.throws(() => workspaceOrderChange({ workspaces }, [first], request), /revision/)
  }
})
