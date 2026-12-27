import assert from "node:assert/strict"
import { test } from "node:test"

import { restoreEvidence } from "./restore-events.mjs"

const workspace = {
  id: "workspace",
  serverId: "local",
  projectId: "project",
  createdAt: "2026-10-01T10:00:00.000Z"
}
const time = "2026-12-01T12:30:00.000Z"
const restored = { ...workspace, isArchived: false }
const warning = { archiveRestoreIncomplete: true }
const headers = { "content-type": "text/event-stream" }

function event(id, kind, subjectId, payload) {
  return {
    id,
    globalEventId: id,
    previousEventId: id - 1,
    kind,
    serverId: workspace.serverId,
    subjectId,
    createdAt: time,
    payload
  }
}

function update(id, changes = {}) {
  return event(id, "workspace.updated", workspace.id, { ...restored, ...changes })
}

function delta(id, changes = {}) {
  return event(id, "navigation.changed", "checkout", {
    eventCursor: id,
    projects: [],
    sessions: [],
    workspaces: [restored],
    panes: [],
    checkouts: [],
    deleted: [],
    ...changes
  })
}

function control(kind, id) {
  return { kind, id, serverId: "", subjectId: "", createdAt: time, payload: {} }
}

function frame(row) {
  return "id: " + row.id + "\nevent: " + row.kind + "\ndata: " + JSON.stringify(row) + "\n\n"
}

function stream(chunks, init = {}, onCancel) {
  const state = { reads: 0, cancellations: 0 }
  const body = new ReadableStream(
    {
      pull(controller) {
        const chunk = chunks[state.reads++]
        if (chunk === undefined) return controller.close()
        if (chunk instanceof Error || chunk instanceof DOMException) return controller.error(chunk)
        if (typeof chunk === "string") return controller.enqueue(Buffer.from(chunk))
        controller.enqueue(chunk)
      },
      cancel() {
        state.cancellations++
        return onCancel?.()
      }
    },
    { highWaterMark: 0 }
  )
  return { response: new Response(body, { headers, ...init }), state }
}

async function evidence(chunks, expected, options = {}) {
  const { from = 0, through = 1, target = workspace, init, onCancel, ended = false } = options
  const { response, state } = stream(chunks, init, onCancel)
  assert.equal(await restoreEvidence(response, from, through, target), expected)
  assert.equal(response.body.locked, false)
  assert.equal(state.cancellations, ended ? 0 : 1)
  return state.reads
}

test("linked global IDs can skip coalesced changes and stop at the post-PATCH cursor", async () => {
  const other = event(14, "workspace.updated", "other", { ...restored, id: "other", ...warning })
  const replay = [
    control("keepalive", 10),
    { ...update(13), previousEventId: 10 },
    other,
    event(15, "session.updated", "session", { text: "private session", ...warning }),
    { ...delta(19), previousEventId: 15 },
    update(20, { rootDirectory: "/private/renamed" }),
    delta(21),
    update(22, warning)
  ].map(frame)
  const reads = await evidence([replay.join(""), frame(update(23))], "complete", {
    from: 10,
    through: 21
  })
  assert.equal(reads, 1)
})

test("a later incomplete warning wins over the initial unarchive and ends the read", async () => {
  const reads = await evidence(
    [frame(update(1)), frame(delta(2)), frame(update(3, warning)), frame(update(4))],
    "incomplete",
    { through: 4 }
  )
  assert.equal(reads, 3)
  await evidence([frame(update(1, warning))], "incomplete")
})

test("only a workspace update for this identity confirms restoration", async () => {
  const other = { ...restored, id: "other", ...warning }
  for (const row of [
    delta(1),
    event(1, "workspace.updated", other.id, other),
    event(1, "session.updated", workspace.id, { ...restored, ...warning })
  ]) {
    await evidence([frame(row)], "unknown")
  }
})

test("a clean update cannot mask a contradiction or workspace identity change", async () => {
  for (const changes of [
    { id: "other" },
    { serverId: "remote" },
    { projectId: "other" },
    { createdAt: "2026-10-01T10:00:00Z" },
    { createdAt: undefined },
    { isArchived: true },
    { isArchived: undefined },
    { isArchived: 0 },
    { archivedAt: time },
    { deletedAt: time }
  ]) {
    await evidence([frame(update(1)), frame(update(2, { ...warning, ...changes }))], "unknown", {
      through: 2
    })
  }

  for (const row of [
    { ...update(2, warning), subjectId: "other" },
    { ...update(2, warning), serverId: "other" },
    { ...update(2, { id: "WORKSPACE" }), subjectId: "WORKSPACE" },
    { ...update(2), payload: null },
    { ...update(2), payload: [] },
    { ...update(2), ...warning },
    update(2, { isArchived: true }),
    update(2, { archiveRestoreIncomplete: "true" }),
    update(2, { archiveRestoreIncomplete: null }),
    event(2, "workspace.deleted", workspace.id, { id: workspace.id }),
    event(2, "workspace.deleted", "other", { id: workspace.id }),
    event(2, "project.deleted", workspace.projectId, { id: workspace.projectId }),
    delta(2, { workspaces: [{ ...restored, isArchived: true }] }),
    delta(2, { workspaces: [restored, restored] }),
    delta(2, { workspaces: [], deleted: [{ table: "workspaces", id: workspace.id }] }),
    delta(2, { deleted: [{ table: "unknown", id: workspace.id }] }),
    delta(2, { eventCursor: 3 })
  ]) {
    await evidence([frame(update(1)), frame(row)], "unknown", { through: 2 })
  }
})

test("broken links, duplicates, regressions and overshoots cannot cover the window", async () => {
  for (const row of [
    { ...update(1), previousEventId: undefined },
    { ...update(1), previousEventId: "0" },
    { ...update(1), previousEventId: 1 },
    { ...update(0), previousEventId: 0 },
    { ...update(1), id: "1", globalEventId: "1" },
    { ...update(1), globalEventId: 2 }
  ]) {
    await evidence([frame(row)], "unknown")
  }

  const fractional = { ...update(1.5), previousEventId: 0 }
  const next = { ...update(2), previousEventId: 1.5 }
  await evidence([frame(fractional), frame(next)], "unknown", { through: 2 })

  for (const row of [
    { ...update(2), previousEventId: 0 },
    { ...event(2, "session.updated", "other", {}), previousEventId: 0 },
    { ...update(1), previousEventId: 1 },
    { ...update(0), previousEventId: 1 },
    { ...update(3), previousEventId: 1 },
    { ...update(2), globalEventId: 1 },
    { ...update(2), previousEventId: undefined },
    { ...update(2), kind: "reset" },
    control("snapshot_required", 2),
    control("keepalive", 2),
    control("keepalive", 0)
  ]) {
    await evidence([frame(update(1)), frame(row), frame(update(2))], "unknown", { through: 2 })
  }
})

test("an empty, reversed, fractional or unsafe window cancels before reading", async () => {
  for (const [from, through] of [
    [-1, 1],
    [0, 0],
    [2, 1],
    [0.5, 1],
    [0, 1.5],
    ["0", 1],
    [0, "1"],
    [0, Number.MAX_SAFE_INTEGER + 1]
  ]) {
    assert.equal(await evidence([frame(update(1))], "unknown", { from, through }), 0)
  }
})

test("each frame needs its own matching SSE ID, name and unambiguous JSON envelope", async () => {
  const valid = frame(update(2))
  for (const invalid of [
    valid.replace("id: 2\n", ""),
    valid.replace("event: workspace.updated\n", ""),
    valid.replace("id: 2", "id: 1"),
    valid.replace("id: 2", "id: 02"),
    valid.replace("event: workspace.updated", "event: session.updated"),
    "id: 2\n" + valid,
    "event: workspace.updated\n" + valid,
    "id: 2\n\n" + valid,
    valid.replace("data: ", "data: {}\ndata: "),
    valid.replace("data: {", "data: {invalid"),
    valid.replace('"isArchived":false', '"isArchived":true,"isArchived":false'),
    valid.replace('"id":2', '"id":2.00000000000000001'),
    frame({ ...update(2), createdAt: undefined }),
    frame({ ...update(2), createdAt: "2026-02-31T00:00:00Z" }),
    frame({ ...update(2), payload: undefined })
  ]) {
    await evidence([frame(update(1)), invalid], "unknown", { through: 2 })
  }
})

test("single-byte chunks preserve UTF-8, comments, multiline data and line endings", async () => {
  const row = { ...update(1, { name: "private 🦐" }), globalEventId: undefined }
  const data = JSON.stringify(row).replace(',"payload"', ',\ndata: "payload"')
  const lines = [
    "\uFEFF: ready",
    "",
    "event:workspace.updated",
    ": note",
    "id:1",
    "data:" + data,
    "",
    ""
  ]
  for (const ending of ["\n", "\r\n", "\r"]) {
    const bytes = Buffer.from(lines.join("\n").replaceAll("\n", ending))
    const chunks = Array.from(bytes, (byte) => Uint8Array.of(byte))
    await evidence(chunks, "complete", {
      init: { headers: { "content-type": "Text/Event-Stream; charset=UTF-8" } }
    })
  }
})

test("EOF and a single split CRLF never dispatch an unfinished event", async () => {
  const line = frame(update(1)).slice(0, -2)
  for (const chunks of [[], [line], [line + "\n"], [line + "\r", "\n"]]) {
    await evidence(chunks, "unknown", { ended: true })
  }
  await evidence([frame(update(1))], "unknown", { through: 2, ended: true })
})

test("invalid UTF-8 and newlines inside JSON strings cannot become valid evidence", async () => {
  const [before, after] = frame(update(1, { name: "private" })).split("private")
  await evidence([before, Uint8Array.of(255), after], "unknown")
  await evidence([before + "\ndata: " + after], "unknown")
})

test("bad responses and malformed targets release the unconsumed body", async () => {
  for (const init of [
    { status: 401 },
    { status: 206 },
    { headers: {} },
    { headers: { "content-type": "text/event-stream-invalid" } },
    { headers: { "content-type": "text/event-stream; charset=utf-16" } },
    { headers: { ...headers, "content-range": "bytes 0-39/100" } }
  ]) {
    assert.equal(await evidence([frame(update(1))], "unknown", { init }), 0)
  }
  for (const target of [null, {}, { ...workspace, createdAt: undefined }]) {
    assert.equal(await evidence([frame(update(1))], "unknown", { target }), 0)
  }
  assert.equal(await restoreEvidence(Response.error(), 0, 1, workspace), "unknown")
})

test("a previously read response cannot hide an earlier event", async () => {
  const { response, state } = stream([frame(update(1, warning)), frame(update(1))])
  const reader = response.body.getReader()
  await reader.read()
  reader.releaseLock()

  assert.equal(await restoreEvidence(response, 0, 1, workspace), "unknown")
  assert.equal(response.body.locked, false)
  assert.equal(state.cancellations, 1)
})

test("read, abort and cancellation failures stay private and release the reader", async () => {
  for (const failure of [new Error("private failure"), new DOMException("private", "AbortError")]) {
    await evidence([frame(update(1)), failure], "unknown", { through: 2, ended: true })
  }
  await evidence([frame(update(1))], "unknown", {
    onCancel() {
      throw new Error("private cancellation")
    }
  })
})

test("the byte and frame budgets also bound comments and unrelated events", async () => {
  const comment = ":" + "é".repeat(256 * 1024) + "\n\n"
  assert.equal(await evidence([comment, comment, frame(update(1))], "unknown"), 2)
  await evidence([frame(update(1)) + comment + comment], "complete")

  const events = [frame(update(1))]
  for (let id = 2; id <= 513; id++) events.push(frame(event(id, "session.updated", "chat", {})))
  assert.equal(await evidence(events, "unknown", { through: 513 }), 512)
})
