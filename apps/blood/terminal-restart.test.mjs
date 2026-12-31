import assert from "node:assert/strict"
import { test } from "node:test"

import {
  attach,
  base64,
  failure,
  fixture,
  frameTypes,
  initial,
  poll,
  success
} from "./terminal-live-fixture.mjs"

const launch = { ...initial, action: "launch", cols: 110, rows: 33 }

function restart(key, changes) {
  return poll(key, 2, { action: "restart", cols: 91, rows: 38, ...changes })
}

function ack(socket, frame) {
  socket.frame({ type: "ack", seq: 0, clientSeq: frame.clientSeq })
}

async function shell(t, options) {
  const s = await fixture(t, options)
  const key = await s.ready()
  s.routes[attach] = (body) => {
    s.writes.push(body)
    if (!body.attachOnly) {
      s.runtime.terminalId = "new-shell"
      s.runtime.websocketPath = "/v1/terminals/new-shell/socket"
    }
    return { status: 201, body: s.runtime }
  }
  return { ...s, key }
}

test("Restart stops only the selected runtime, waits for its acknowledgement then starts in its checkout", async (t) => {
  const stop = Promise.withResolvers()
  const s = await shell(t, {
    onTerminate(socket, frame) {
      socket.frame({ type: "exit", seq: 1, exitCode: 0 })
      stop.resolve(() => ack(socket, frame))
    }
  })
  const request = restart(s.key)
  const response = s.send(request)
  const confirm = await stop.promise
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus", "close"])
  assert.deepEqual(s.writes, [s.writes[0], s.writes[0]])
  assert.equal(s.writes[0].attachOnly, true)
  failure(await s.send(request), request)
  confirm()
  success(await response, request, { status: "restarted" })
  assert.deepEqual(s.closed, [s.urls[0]])
  assert.deepEqual(s.writes[2], { sessionId: "shell-session", cwd: s.root, cols: 91, rows: 38 })
  failure(await s.send(request), request)
  const next = await s.ready({ ...initial, visit: 2 })
  assert.notEqual(next, s.key)
  assert.match(s.urls[1], /\/new-shell\/socket/)
  assert.equal(s.writes[3].attachOnly, true)
  assert.equal(s.writes.length, 4)
  failure(await s.send(restart(s.key, { visit: 2 })), request)
  await s.ready(poll(next, 2, { visit: 2, input: base64("a") }))
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus", "close", "resize", "focus", "input"])
})

test("the close acknowledgement can arrive without an exit and never calls the normal detach route", async (t) => {
  const s = await shell(t)
  const request = restart(s.key)
  success(await s.send(request), request, { status: "restarted" })
  assert.equal(s.writes.length, 3)
  assert.equal(s.closed.length, 1)
})

test("the last output from an exited console allows a fresh Start Terminal without stopping anything", async (t) => {
  const s = await shell(t)
  s.sockets[0].frame({ type: "exit", seq: 1, exitCode: 1 })
  await s.ready(poll(s.key, 2), { status: "exited" })
  const request = { ...launch, visit: 2 }
  const key = await s.ready(request)
  assert.notEqual(key, s.key)
  assert.deepEqual(s.writes[1], { sessionId: "shell-session", cwd: s.root, cols: 110, rows: 33 })
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus", "resize", "focus"])
  failure(await s.send(request), request)
  assert.equal(s.writes.length, 2)
})

test("launch can recover a saved pane with no shell and cannot replace a live visit", async (t) => {
  const s = await fixture(t)
  const original = s.routes[attach]
  s.routes[attach] = () => ({ status: 404, body: {} })
  failure(await s.send(initial), initial, "changed")
  s.routes[attach] = original
  const key = await s.ready({ ...launch, visit: 2 })
  for (const change of [{}, { focused: false }, { key }, { serial: 2 }, { input: base64("e") }]) {
    const invalid = { ...launch, visit: 3, ...change }
    failure(await s.send(invalid), invalid)
  }
  await s.ready(poll(key, 2, { visit: 2 }))
  assert.equal(s.writes.length, 1)
})

test("a parked, stale, impure or replayed restart cannot send close or alter the live serial", async (t) => {
  const s = await shell(t)
  for (const change of [
    { focused: false },
    { serial: 3 },
    { visit: 9 },
    { key: "" },
    { input: base64("x") }
  ]) {
    const invalid = restart(s.key, change)
    failure(await s.send(invalid), invalid)
  }
  await s.ready(poll(s.key, 2, { focused: false }))
  const parked = restart(s.key, { serial: 3 })
  failure(await s.send(parked), parked)
  await s.ready(poll(s.key, 3))
  assert.equal(s.writes.length, 1)
  assert.equal(frameTypes(s.frames).includes("close"), false)
})

test("a different runtime mapping never receives the old visit's termination", async (t) => {
  const s = await shell(t)
  s.runtime.terminalId = "other"
  s.runtime.websocketPath = "/v1/terminals/other/socket"
  const request = restart(s.key)
  failure(await s.send(request), request, "changed")
  assert.equal(s.writes.length, 2)
  assert.equal(frameTypes(s.frames).includes("close"), false)
})

test("an ownership change during the runtime lookup aborts before any close frame", async (t) => {
  const s = await shell(t)
  const original = s.routes[attach]
  s.routes[attach] = (body) => {
    s.tab.resourceId = "elsewhere"
    return original(body)
  }
  const request = restart(s.key)
  failure(await s.send(request), request, "changed")
  assert.equal(frameTypes(s.frames).includes("close"), false)
  assert.equal(s.writes.length, 2)
})

test("changing the pane during shutdown prevents starting a process for its new owner", async (t) => {
  const s = await shell(t, {
    onTerminate(socket, frame) {
      s.tab.createdAt = "2025-01-02T03:04:05.567Z"
      ack(socket, frame)
    }
  })
  const request = restart(s.key)
  failure(await s.send(request), request, "changed")
  assert.equal(s.writes.length, 2)
  assert.equal(frameTypes(s.frames).at(-1), "close")
})

for (const outcome of ["failure", "disconnect", "invalid exit"]) {
  test("restart never launches a replacement after " + outcome, async (t) => {
    const s = await shell(t, {
      onTerminate(socket, frame) {
        if (outcome === "failure") socket.frame({ seq: 0, type: "error", message: "hidden" })
        else if (outcome === "disconnect") socket.close()
        else socket.frame({ seq: 2, type: "exit" })
        ack(socket, frame)
      }
    })
    const request = restart(s.key)
    failure(await s.send(request), request, "changed")
    failure(await s.send(request), request)
    assert.equal(s.writes.length, 2)
    assert.equal(s.frames.filter((frame) => frame.type === "close").length, 1)
  })
}

test("a repeated terminal ID does not confirm a new shell or trigger a second attempt", async (t) => {
  const s = await fixture(t)
  const key = await s.ready()
  const request = restart(key)
  failure(await s.send(request), request, "changed")
  failure(await s.send(request), request)
  assert.equal(s.writes.length, 3)
})

test("browsing rejects launch and restart without writes or sockets", async (t) => {
  const s = await fixture(t, { mode: "read-only" })
  for (const request of [launch, restart("invalid")])
    await assert.rejects(s.send(request), /Unknown workspace tab/)
  assert.deepEqual(s.writes, [])
  assert.deepEqual(s.urls, [])
})
