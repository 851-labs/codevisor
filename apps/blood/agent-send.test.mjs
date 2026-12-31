import assert from "node:assert/strict"
import test from "node:test"

import { chat, createdAt, mirrorTranscript } from "./delivery-fixture.mjs"
import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { detail as pending, first, owner } from "./question-fixture.mjs"
import { relativeServer } from "./relative-fixture.mjs"
import { exampleRelative } from "./remote-relatives-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { managedClient } from "./worktree.mjs"

async function example(t, attached = false, location) {
  const f = await activeOffice(t, location)
  const model = exampleRelative(f.data, attached)
  if (attached) (await f.room.prepare(false)).apply()
  else {
    const { family } = await f.relay(f.id)
    const [row] = family.children
    const selection = { source: f.id, id: row.id, key: row.agent_key, op: "open" }
    assert.equal((await f.relay("@relative:" + JSON.stringify(selection))).ok, true)
  }
  t.after(() => {
    assert.deepEqual(f.pair.errors, [])
    assert.deepEqual(f.local, [])
  })
  const session = model.child.id
  const read = () => f.relay(session)
  const send = (ticket, text = "Check again.", retry = false) =>
    f.relay("@send:" + JSON.stringify({ session, ticket, text, retry, files: [] }))
  return { ...f, ...model, read, send }
}

test(
  "a newly attached child accepts follow-ups on its own machine and keeps parent prompts separate",
  mac,
  async (t) => {
    const f = await example(t)
    const original = structuredClone(f.data.page.items)
    const page = await f.read()
    assert.ok(page.ticket, JSON.stringify(page))
    const [line] = page.lines
    assert.equal(line.author, "Parent agent")
    assert.equal(line.text, "Check the labels for contrast.")
    assert.equal(line.notice, true)
    assert.equal(line.user, false)
    const receipt = await f.send(page.ticket)
    assert.equal(receipt.delivery, "accepted", JSON.stringify(receipt))
    assert.equal(f.data.log.at(-1).route, "sessions/" + f.child.id + "/prompt")
    const updated = await f.read()
    assert.equal(updated.lines[2].text, "Check again.")
    assert.equal(updated.lines[2].user, true)
    assert.ok(updated.ticket)
    assert.deepEqual(f.data.page.items, original)
    assert.equal(f.data.log.length, 3)
  }
)

test(
  "an existing child on the managed worktree keeps the parent ownership when reopened",
  mac,
  async (t) => {
    const f = await example(t, true, "newWorktree")
    assert.ok(f.child.worktreeName)
    const initial = await f.read()
    assert.ok(initial.ticket)
    const parent = await f.relay(f.id)
    assert.equal(parent.family.children[0].id, f.child.id)
    const again = await f.read()
    assert.ok(again.ticket)
    f.source.title = "Garden project"
    const result = await f.send(again.ticket)
    assert.equal(result.delivery, "accepted")
    assert.equal(f.data.log.at(-1).route, "sessions/" + f.child.id + "/prompt")
  }
)

for (const [name, change] of [
  [
    "removed parent",
    (f) => {
      f.nav.sessions.shift()
    }
  ],
  [
    "duplicate parent",
    (f) => {
      f.nav.sessions.push(structuredClone(f.source))
    }
  ],
  [
    "changed parent account",
    (f) => {
      f.source.harnessAccountId = "another"
    }
  ],
  [
    "replaced parent",
    (f) => {
      f.source.createdAt = "2026-02-14T09:00:00Z"
    }
  ],
  [
    "replaced parent pane",
    (f) => {
      f.nav.panes[0].id = "new-pane"
    }
  ],
  [
    "archived parent",
    (f) => {
      f.source.isArchived = true
    }
  ],
  [
    "detached agent",
    (f) => {
      f.child.isDetached = true
    }
  ],
  [
    "parent on another machine",
    (f) => {
      f.child.createdByAgentMachineId = "different"
    }
  ],
  [
    "restricted parent",
    (f) => {
      f.source.private = true
    }
  ],
  [
    "blocked agent",
    (f) => {
      f.child.blocked = true
    }
  ],
  [
    "bot parent",
    (f) => {
      f.source.isBot = true
    }
  ],
  [
    "a creator cycle",
    (f) => {
      Object.assign(f.source, {
        createdBy: "agent",
        createdByAgentId: f.child.id,
        createdByAgentMachineId: f.source.serverId
      })
    }
  ]
]) {
  test("remote child delivery refuses a stale offer after " + name, mac, async (t) => {
    const f = await example(t, true)
    const { ticket } = await f.read()
    assert.ok(ticket)
    const before = f.data.log.length
    change(f)
    f.nav.eventCursor++
    const result = await f.send(ticket)
    assert.notEqual(result.delivery, "accepted")
    assert.equal(f.data.log.length, before)
  })
}

test("only the exact parent can supply an attributed instruction", mac, async (t) => {
  const f = await example(t, true)
  const worker = f.controls.worker
  worker.items[0].sentByAgentId = "other"
  const page = await f.read()
  assert.doesNotMatch(JSON.stringify(page), /Check the labels|Parent agent/)
  assert.ok(page.ticket)
  worker.items[0].sentByAgentId = f.source.id
  worker.items[0].sentByAgentMachineId = "other"
  assert.doesNotMatch(JSON.stringify(await f.read()), /Check the labels|Parent agent/)
  worker.items[0].sentByAgentMachineId = f.source.serverId
  worker.items[0].hidden = true
  assert.doesNotMatch(JSON.stringify(await f.read()), /Check the labels|Parent agent/)
})

test(
  "a workspace-less intermediate creator links the child to the original workspace",
  mac,
  async (t) => {
    const f = await example(t, true)
    const middle = { ...f.child, id: "middle", agentSessionId: "another" }
    delete middle.workspaceId
    f.nav.sessions.push(middle)
    f.child.createdByAgentId = middle.id
    f.controls.worker.items[0].sentByAgentId = middle.id
    const page = await f.read()
    assert.ok(page.ticket)
    assert.equal(page.lines[0].author, "Parent agent")
    middle.createdByAgentMachineId = "other"
    const next = await f.read()
    assert.equal(next.ticket, undefined)
    assert.doesNotMatch(JSON.stringify(next), /Check the labels|Parent agent/)
  }
)

const local = { skip: process.platform === "win32" }

async function localChild(t, access = "interactive", prepare = () => {}) {
  const f = await relativeServer(t)
  const { detail, child } = f
  f.attach("worker-tab")
  const session = child.id
  const [input, output] = chat().detail.items
  detail.items = [
    {
      ...input,
      sessionId: session,
      text: "Check the layout.",
      sentByAgentId: f.source,
      sentByAgentMachineId: child.serverId
    },
    { ...output, sessionId: session, text: "Ready." }
  ]
  detail.nextAfter = "after:2"
  mirrorTranscript(detail)
  const prompts = []
  f.routes["POST /v1/sessions/" + session + "/prompt"] = (body) => {
    prompts.push(body)
    return {
      status: 202,
      body: { sessionId: session, queueItemId: body.messageId, accepted: true, delivered: "sent" }
    }
  }
  prepare(f)
  const client = await managedClient(f.home, access)
  t.after(() => client.close())
  return { ...f, client, prompts, read: () => client.open(session), session }
}

test("a local child can be messaged once with the existing live client", local, async (t) => {
  const f = await localChild(t)
  const page = await f.read()
  assert.equal(page.lines[0].author, "Parent agent", JSON.stringify(page))
  assert.ok(page.ticket, JSON.stringify(page))
  const request = {
    session: f.session,
    ticket: page.ticket,
    text: "Check the wide layout too.",
    retry: false,
    files: []
  }
  assert.equal(await f.client.submit(request), "accepted")
  assert.equal(await f.client.submit({ ...request, retry: true }), "accepted")
  assert.equal(f.prompts.length, 1)
  assert.equal(f.prompts[0].text, request.text)
})

test(
  "a read-only window can see the agent instructions without obtaining a ticket",
  local,
  async (t) => {
    const f = await localChild(t, "read-only")
    const page = await f.read()
    assert.equal(page.lines[0].author, "Parent agent")
    assert.equal(page.ticket, undefined)
    assert.equal(f.prompts.length, 0)
  }
)

async function earlier(t) {
  const f = await localChild(t, "interactive", ({ detail, child, routes }) => {
    const prior = structuredClone(detail.items)
    for (const item of detail.items) {
      item.sequence += 2
      item.id = "recent-" + item.id
      item.text = "Recent message"
      delete item.sentByAgentId
      delete item.sentByAgentMachineId
    }
    mirrorTranscript(detail)
    Object.assign(detail, { nextAfter: "after:4", hasMore: true, nextBefore: "3" })
    routes["GET /v1/sessions/" + child.id + "/transcript?limit=16&before=3"] = () => ({
      status: 200,
      body: {
        hasMore: false,
        hasNewer: true,
        nextAfter: "after:2",
        items: prior,
        eventCursor: detail.eventCursor
      }
    })
  })
  const page = await f.read()
  assert.equal(page.before, "3")
  return { ...f, load: () => f.client.open("history:" + f.session + ":" + page.before) }
}

test(
  "earlier parent instructions use their verified sender on every history request",
  local,
  async (t) => {
    const f = await earlier(t)
    const past = await f.load()
    assert.equal(past.lines[0].author, "Parent agent")
    assert.equal(past.lines[0].text, "Check the layout.")
  }
)

test(
  "a changed creator invalidates the history cursor before presenting older instructions",
  local,
  async (t) => {
    const f = await earlier(t)
    f.navigation.sessions[0].isArchived = true
    await assert.rejects(f.load())
    assert.equal(f.prompts.length, 0)
  }
)

function turn(f, fields) {
  Object.assign(f.child, fields)
  Object.assign(f.detail.session, fields)
}

function asking(f) {
  const form = pending()
  turn(f, { sidebarState: "waitingForUser", actionRequired: true, actionRequiredKind: "question" })
  f.detail.items[1] = { ...owner(form), sessionId: f.child.id }
  f.detail.pendingQuestion = form.pendingQuestion
  mirrorTranscript(f.detail)
  const id = form.pendingQuestion.questionId
  const path =
    "POST /v1/sessions/" + f.child.id + "/questions/" + encodeURIComponent(id) + "/answer"
  f.routes[path] = (body) => {
    f.controls.sent.push(body)
    return { status: 202, body: { questionId: id, outcome: body.outcome } }
  }
}

function working(f) {
  turn(f, { sidebarState: "inProgress", workingStartedAt: createdAt })
  Object.assign(owner(f.detail), { turnId: "child-turn", startedAt: createdAt, isGenerating: true })
  mirrorTranscript(f.detail)
  f.routes["POST /v1/sessions/" + f.child.id + "/cancel"] = (body) => {
    f.controls.sent.push(body)
    return { status: 202, body: { cancelled: true } }
  }
}

test("a workspace agent accepts its own question once", local, async (t) => {
  const f = await localChild(t, "interactive", asking)
  const view = await f.read()
  const ticket = view.question?.ticket
  assert.ok(ticket, JSON.stringify(view))
  const input = { ticket, ...first }
  assert.equal((await f.client.answer(input)).ok, true)
  assert.equal((await f.client.answer(input)).ok, false)
  assert.equal(f.controls.sent.length, 1)
})

test("a workspace agent running for its parent can be stopped once", local, async (t) => {
  const f = await localChild(t, "interactive", working)
  const view = await f.read()
  const ticket = view.stop_ticket
  assert.ok(ticket, JSON.stringify(view))
  const input = { ticket, session: f.session }
  assert.equal((await f.client.stop(input)).ok, true)
  assert.equal((await f.client.stop(input)).ok, false)
  assert.equal(f.controls.sent.length, 1)
})

for (const [name, prepare] of [
  ["answer", asking],
  ["stop", working]
]) {
  test(
    "a changed ancestor prevents a workspace agent " + name + " at dispatch",
    local,
    async (t) => {
      const f = await localChild(t, "interactive", prepare)
      const view = await f.read()
      const ticket = view.stop_ticket ?? view.question?.ticket
      assert.ok(ticket)
      const key = "/v1/navigation"
      const snapshot = structuredClone(f.navigation)
      let count = 0
      f.pages.delete(key)
      f.routes["GET " + key] = () => {
        if (++count === 2) snapshot.sessions[0].harnessAccountId = "replacement"
        return { status: 200, body: snapshot }
      }
      const input = name === "stop" ? { ticket, session: f.session } : { ticket, ...first }
      assert.equal((await f.client[name](input)).ok, false)
      assert.equal(count, 2)
      assert.deepEqual(f.controls.sent, [])
    }
  )
}

for (const [name, stage] of [
  ["answer", asking],
  ["stop", working]
]) {
  test(
    "a connected child can " + name + " an in-flight request on the original machine",
    mac,
    async (t) => {
      const f = await example(t, true)
      const routes = {}
      stage({ ...f, detail: f.controls.worker, routes, controls: { sent: f.writes } })
      const [key] = Object.keys(routes)
      const target = key.slice("POST /v1/".length)
      f.data.replies.set(target, (body) => routes[key](body).body)
      const page = await f.read()
      const ticket = page.stop_ticket ?? page.question?.ticket
      assert.ok(ticket, JSON.stringify(page))
      const input = name === "stop" ? { ticket, session: f.child.id } : { ticket, ...first }
      const route = "@" + name + ":" + JSON.stringify(input)
      const reply = await f.relay(route)
      assert.ok(reply.ok, JSON.stringify(reply))
      assert.equal((await f.relay(route)).ok, false)
      assert.equal(f.pair.requests.filter((r) => r.path === "/v1/" + target).length, 1)
      assert.equal(f.writes.length, 1)
    }
  )
}

const answerRoute = (id) => "sessions/active/questions/" + id + "/answer"

test("connected questions keep the canonical provider ID as one path component", () => {
  for (const id of [
    "call:layout/2?view=1",
    "7",
    "team-3.4",
    "f74b4fad-828e-4156-a075-77010a52ecc0"
  ]) {
    const route = answerRoute(encodeURIComponent(id))
    assert.ok(remoteRoute(route, "POST"))
    assert.ok(remoteRoute(route, "POST", "sandbox"))
    assert.equal(remoteRoute(route, "GET"), false)
  }
  for (const invalid of [
    "",
    "call:layout/2?view=1",
    "call%3alayout",
    "%",
    "%2520",
    "id?view=1",
    "other/suffix"
  ]) {
    assert.equal(remoteRoute(answerRoute(invalid), "POST"), false)
  }
})
