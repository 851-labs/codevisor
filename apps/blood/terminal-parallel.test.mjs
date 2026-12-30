import assert from "node:assert/strict"
import { test } from "node:test"

import {
  attach,
  base64,
  binary,
  failure,
  fixture,
  frameTypes,
  initial,
  inputs,
  success,
  trackedSockets
} from "./terminal-live-fixture.mjs"
import { liveTerminal } from "./terminal-live.mjs"

const worker = { ...initial, tab: "terminal:worker", visit: 2 }
const hidden = { ...worker, focused: false }

async function terminals(t, { extras = [], ...options } = {}) {
  const s = await fixture(t, {
    ...options,
    initialize(navigation, tab) {
      for (const id of ["worker", ...extras]) {
        navigation.panes.push({ ...tab, id, resourceId: id + "-session", title: id })
      }
    }
  })
  s.routes[attach] = (body) => {
    s.writes.push(body)
    const terminalId = "pty-" + body.sessionId
    const websocketPath = "/v1/terminals/" + terminalId + "/socket"
    return { status: 201, body: { terminalId, websocketPath, nextOutputSeq: 0 } }
  }
  return s
}

async function open(s, message = initial) {
  const key = await s.ready(message)
  const socket = s.sockets.at(-1)
  const poll = (serial, changes) => ({ ...message, action: "poll", serial, key, ...changes })
  return { key, socket, poll }
}

test("two shells buffer independently and only the foreground shell takes size and input", async (t) => {
  const s = await terminals(t)
  const a = await open(s)
  const b = await open(s, hidden)
  assert.notEqual(a.key, b.key)
  assert.deepEqual(
    s.writes.map((body) => body.sessionId),
    ["shell-session", "worker-session"]
  )
  assert.match(a.socket.url, /\/pty-shell-session\/socket\?/)
  assert.match(b.socket.url, /\/pty-worker-session\/socket\?/)
  assert.deepEqual(s.closed, [])

  a.socket.frame(binary(1, "A"))
  b.socket.frame(binary(1, "B"))
  const size = { cols: 112, rows: 32 }
  await s.ready(b.poll(2, size), { data: base64([1, 0, 0, 0, 1, 66]) })
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus", "hide"])

  await s.ready(b.poll(3, { ...size, focused: true, input: base64("make\r") }))
  assert.deepEqual(frameTypes(s.frames.slice(3)), ["hide", "resize", "focus", "input"])
  assert.deepEqual(frameTypes(a.socket.frames), ["resize", "focus", "hide"])
  assert.deepEqual(frameTypes(b.socket.frames), ["hide", "resize", "focus", "input"])
  assert.equal(b.socket.frames[1].cols, size.cols)
  assert.equal(b.socket.frames[1].rows, size.rows)

  await s.ready(a.poll(2, { focused: false }), { data: base64([1, 0, 0, 0, 1, 65]) })
  await s.ready(b.poll(4, { ...size, focused: true }))
  assert.equal(s.frames.length, 7)
  await s.ready(a.poll(3, { input: base64("pwd\r") }))
  assert.deepEqual(frameTypes(s.frames.slice(7)), ["hide", "resize", "focus", "input"])
  assert.deepEqual(inputs(a.socket.frames), ["pwd\r"])
  assert.deepEqual(inputs(b.socket.frames), ["make\r"])

  b.socket.frame(binary(2, "ok"))
  const close = a.poll(4, { action: "close", focused: false })
  success(await s.send(close), close, { status: "closed" })
  assert.deepEqual(s.closed, [a.socket.url])
  await s.ready(b.poll(5, { focused: true }), { data: base64([1, 0, 0, 0, 2, 111, 107]) })
  assert.deepEqual(s.calls(), [attach, attach])
})

test("focused opens hide the prior shell and only a newer visit to the same tab replaces it", async (t) => {
  const s = await terminals(t)
  const old = await open(s)
  const b = await open(s, worker)
  assert.deepEqual(frameTypes(s.frames), ["resize", "focus", "hide", "resize", "focus"])
  assert.deepEqual(frameTypes(old.socket.frames), ["resize", "focus", "hide"])
  const stale = { ...initial, visit: worker.visit }
  failure(await s.send(stale), stale)
  assert.deepEqual(s.closed, [])

  const a = await open(s, { ...initial, visit: 3, focused: false })
  assert.notEqual(old.key, a.key)
  assert.deepEqual(s.closed, [old.socket.url])
  assert.equal(old.socket.readyState, 3)
  old.socket.frame(binary(1, "old"))
  a.socket.frame(binary(1, "a"))
  b.socket.frame(binary(1, "b"))
  const input = base64("late")
  for (const request of [
    old.poll(2),
    old.poll(2, { action: "close" }),
    a.poll(2, { focused: true, key: b.key, input }),
    a.poll(2, { action: "close", visit: worker.visit }),
    b.poll(2, { tab: initial.tab, input }),
    b.poll(2, { key: a.key, action: "close" }),
    b.poll(3, { action: "close" })
  ])
    failure(await s.send(request), request)

  await s.ready(b.poll(2), { data: base64([1, 0, 0, 0, 1, 98]) })
  await s.ready(a.poll(2), { data: base64([1, 0, 0, 0, 1, 97]) })
  assert.deepEqual(frameTypes(b.socket.frames), ["resize", "focus"])
  assert.deepEqual(frameTypes(a.socket.frames), ["hide"])
  assert.deepEqual(s.closed, [old.socket.url])
  assert.deepEqual(s.calls(), [attach, attach, attach])
})

test("losing a background pane discards only its buffered bytes", async (t) => {
  const s = await terminals(t)
  const a = await open(s)
  const b = await open(s, worker)
  a.socket.frame(binary(1, "private"))
  b.socket.frame(binary(1, "B"))
  s.tab.resourceId = "replacement"

  const poll = a.poll(2, { focused: false })
  failure(await s.send(poll), poll, "changed")
  assert.deepEqual(s.closed, [a.socket.url])
  await s.ready(b.poll(2, { input: base64("go") }), { data: base64([1, 0, 0, 0, 1, 66]) })
  assert.deepEqual(frameTypes(b.socket.frames), ["resize", "focus", "input"])
})

test("foreground output cannot postpone the idle ownership check of a hidden shell", async (t) => {
  const s = await terminals(t)
  let now = 3000
  t.mock.method(performance, "now", () => now)
  const a = await open(s, { ...initial, focused: false })
  const b = await open(s, worker)
  s.tab.resourceId = "replacement"

  now += 1499
  await s.ready(a.poll(2))
  b.socket.frame(binary(1, ">"))
  await s.ready(b.poll(2), { data: base64([1, 0, 0, 0, 1, 62]) })
  now++
  const check = a.poll(3)
  failure(await s.send(check), check, "changed")
  assert.deepEqual(s.closed, [a.socket.url])
  await s.ready(b.poll(3))
})

test("a reassigned foreground pane cannot receive hide or block a verified focus transfer", async (t) => {
  const s = await terminals(t)
  const a = await open(s)
  const b = await open(s, hidden)
  assert.deepEqual(s.closed, [])
  s.tab.resourceId = "replacement"

  await s.ready(b.poll(2, { focused: true, input: base64("ok") }))
  assert.deepEqual(s.closed, [a.socket.url])
  assert.deepEqual(frameTypes(a.socket.frames), ["resize", "focus"])
  assert.deepEqual(frameTypes(b.socket.frames), ["hide", "resize", "focus", "input"])
})

test("a failed second handshake leaves the first shell focused with its output intact", async (t) => {
  const s = await terminals(t, {
    before(socket, { navigation }) {
      if (!socket.url.includes("/pty-worker-session/")) return
      socket.frame(binary(1, "private"))
      navigation.panes.find((pane) => pane.id === "worker").resourceId = "replacement"
    }
  })
  const a = await open(s)
  a.socket.frame(binary(1, "$"))
  failure(await s.send(worker), worker, "changed")
  failure(await s.send(worker), worker)
  assert.deepEqual(s.closed, [s.urls[1]])
  assert.deepEqual(s.sockets[1].frames, [])
  await s.ready(a.poll(2), { data: base64([1, 0, 0, 0, 1, 36]) })
  assert.deepEqual(frameTypes(a.socket.frames), ["resize", "focus"])
  assert.deepEqual(s.calls(), [attach, attach])
})

test("a shell that exits during attachment delivers its final bytes without taking focus", async (t) => {
  const s = await terminals(t, {
    before(socket) {
      if (!socket.url.includes("/pty-worker-session/")) return
      socket.frame(binary(1, "!"))
      socket.frame({ type: "exit", seq: 2, exitCode: 0 })
    }
  })
  const a = await open(s)
  success(await s.send(worker), worker, { status: "exited", data: base64([1, 0, 0, 0, 1, 33]) })
  await s.ready(a.poll(2, { input: base64("x") }))
  assert.deepEqual(frameTypes(a.socket.frames), ["resize", "focus", "input"])
  assert.deepEqual(s.closed, [s.urls[1]])
})

test("a failed hidden stream cannot take focus on its next poll", async (t) => {
  const s = await terminals(t)
  const a = await open(s)
  const b = await open(s, hidden)
  b.socket.dispatchEvent(new Event("error"))
  const poll = b.poll(2, { focused: true })
  failure(await s.send(poll), poll, "failed")
  await s.ready(a.poll(2))
  assert.deepEqual(frameTypes(a.socket.frames), ["resize", "focus"])
  assert.deepEqual(s.closed, [b.socket.url])
})

test("unfocused polls renew only their own idle timeout and stale traffic renews neither", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const controller = new AbortController()
  t.after(() => controller.abort())
  const owners = new Map([
    [initial.tab, { terminalId: "shell" }],
    [worker.tab, { terminalId: "worker" }]
  ])
  const reader = liveTerminal(
    { port: 4567, signal: controller.signal },
    owners,
    (tab, owner) => assert.equal(owner, owners.get(tab)),
    (owner) => owner
  )
  const s = trackedSockets(t, { client: { open: reader } })
  const a = await open(s)
  const b = await open(s, hidden)
  t.mock.timers.tick(20000)
  await s.ready(b.poll(2))
  const stale = a.poll(2, { key: b.key })
  failure(await s.send(stale), stale)

  t.mock.timers.tick(24999)
  assert.deepEqual(s.closed, [])
  t.mock.timers.tick(1)
  assert.deepEqual(s.closed, [a.socket.url])
  const expired = a.poll(2, { input: base64("late") })
  failure(await s.send(expired), expired)
  b.socket.frame(binary(1, "B"))
  await s.ready(b.poll(3), { data: base64([1, 0, 0, 0, 1, 66]) })

  t.mock.timers.tick(44999)
  assert.deepEqual(s.closed, [a.socket.url])
  t.mock.timers.tick(1)
  assert.deepEqual(s.closed, s.urls)
  const late = b.poll(4)
  failure(await s.send(late), late)
  assert.deepEqual(inputs(s.frames), [])
})

test("eight streams reject a ninth without attachment or eviction and allow replacement at capacity", async (t) => {
  const extras = Array.from({ length: 7 }, (_, i) => "job-" + i)
  const s = await terminals(t, { extras })
  const first = await open(s)
  const others = [await open(s, hidden)]
  for (const id of extras.slice(0, 6)) {
    others.push(await open(s, { ...hidden, tab: "terminal:" + id, visit: others.length + 2 }))
  }
  const ninth = { ...initial, tab: "terminal:job-6", visit: 9 }
  failure(await s.send(ninth), ninth)
  assert.equal(s.writes.length, 8)
  assert.equal(s.urls.length, 8)
  assert.deepEqual(s.closed, [])
  assert.deepEqual(frameTypes(first.socket.frames), ["resize", "focus"])

  const replacement = await open(s, { ...initial, visit: 10 })
  assert.deepEqual(s.closed, [first.socket.url])
  for (const other of others) await s.ready(other.poll(2))
  const close = replacement.poll(2, { action: "close" })
  success(await s.send(close), close, { status: "closed" })
  await open(s, { ...ninth, visit: 11 })
  assert.equal(s.writes.length, 10)
  assert.deepEqual(s.closed, [first.socket.url, replacement.socket.url])
})

test("an outstanding keystroke guards the whole connection and uncertainty retires only its sender", async (t) => {
  const written = Promise.withResolvers()
  const s = await terminals(t, { onInput: written.resolve })
  const a = await open(s)
  const b = await open(s, hidden)
  b.socket.frame(binary(1, "B"))
  const press = a.poll(2, { input: base64("run\r") })
  const sent = s.send(press)
  assert.equal(await Promise.race([written.promise, sent]), a.socket)
  const poll = b.poll(2)
  failure(await s.send(poll), poll)
  a.socket.dispatchEvent(new Event("close"))
  failure(await sent, press, "unconfirmed")
  failure(await s.send(press), press)
  assert.deepEqual(s.closed, [a.socket.url])
  await s.ready(poll, { data: base64([1, 0, 0, 0, 1, 66]) })
  await open(s, { ...initial, visit: 3 })
  assert.deepEqual(inputs(s.frames), ["run\r"])
})

test("client abort closes both streams and prevents late polls and opens", async (t) => {
  const s = await terminals(t)
  const a = await open(s)
  const b = await open(s, worker)
  assert.deepEqual(s.closed, [])
  await s.client.close()
  assert.deepEqual(s.closed, s.urls)
  for (const request of [a.poll(2), b.poll(2), { ...initial, visit: 3 }])
    failure(await s.send(request), request)
  assert.deepEqual(s.calls(), [attach, attach])
})

for (const action of ["poll", "close", "focus"]) {
  test(
    "the reviewed text input survives background " + action + " only while its pane keeps focus",
    async (t) => {
      const s = await terminals(t)
      s.routes["GET /v1/terminals/pty-shell-session/screen?format=text"] = () => ({
        status: 200,
        body: s.screen
      })
      const stream = await open(s, hidden)
      const attachShell = s.routes[attach]
      s.routes[attach] = (body) => {
        const result = attachShell(body)
        result.body.nextOutputSeq = 3
        return result
      }
      assert.equal((await s.client.open("@terminal:shell")).ok, true)
      const { terminal } = await s.client.open("@terminal-compose:shell")
      const ticket = terminal.input_ticket
      assert.match(ticket, /^[a-f0-9-]{36}$/)
      const message = stream.poll(2, {
        action: action === "close" ? "close" : "poll",
        focused: action === "focus"
      })
      assert.equal((await s.send(message)).ok, true)
      const request = "@terminal-input:" + JSON.stringify({ ticket, text: "echo pane" })
      const response = await s.client.open(request)
      assert.equal(response.reason, action === "focus" ? "changed" : "sent")
      const sent = s.frames.filter((x) => x.type === "input")
      assert.deepEqual(
        sent.map((x) => x.data),
        action === "focus" ? [] : ["echo pane\r"]
      )
      assert.equal((await s.client.open(request)).reason, "changed")
    }
  )
}
