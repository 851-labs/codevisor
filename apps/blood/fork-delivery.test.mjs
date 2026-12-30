import assert from "node:assert/strict"
import { test } from "node:test"

import { conversation } from "./conversation.mjs"
import { chat, later, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { destination } from "./delivery-rules.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { runningTurn } from "./running-turn.mjs"
import { managedClient } from "./worktree.mjs"

const linkage = {
  createdBy: "user",
  forkedFromAgentId: "original",
  forkedFromAgentMachineId: "local"
}

function addMarker(page) {
  const { items } = page.detail
  const sequence = items.at(-1).sequence + 1
  items.push({
    id: "marker-" + sequence,
    sessionId,
    sequence,
    createdAt: later,
    updatedAt: later,
    text: "Forked from private title",
    isGenerating: false,
    hasDetails: false,
    role: "user",
    origin: "fork",
    revision: 1
  })
  mirrorTranscript(page.detail)
}

function fork() {
  const page = chat()
  setSession(page, linkage)
  addMarker(page)
  return page
}

function target({ expected, navigation, detail }) {
  return destination(expected, navigation, detail)
}

test("local forks keep Send after a copied answer, including repeated forks", () => {
  const f = fork()
  assert.equal(target(f).forkedFrom, "original")
  addMarker(f)
  assert.equal(target(f).sessionId, sessionId)
  const reply = conversation(f.expected, f.detail)
  const lines = reply.lines.slice(-2)
  assert.deepEqual(
    lines.map((line) => line.text),
    ["Chat forked", "Chat forked"]
  )
  assert.ok(lines.every((line) => line.notice && !line.user && line.forked))
  assert.ok(!JSON.stringify(reply).includes("private title"))
})

test("fork notices never substitute for a completed assistant or an aligned copy", () => {
  const f = fork()
  f.detail.items.splice(1, 1)
  f.detail.items[1].sequence = 2
  mirrorTranscript(f.detail)
  assert.equal(target(f), undefined)
  f.detail.items.shift()
  mirrorTranscript(f.detail)
  assert.equal(target(f), undefined)
  const changed = fork()
  changed.detail.conversation[2].text = "Other"
  assert.equal(target(changed), undefined)
  assert.equal(conversation(changed.expected, changed.detail).lines.length, 2)
})

test("missing or conflicting local parent identity keeps the marker ineligible", () => {
  for (const patch of [
    { forkedFromAgentId: undefined, forkedFromAgentMachineId: undefined },
    { forkedFromAgentId: undefined },
    { forkedFromAgentId: sessionId.toUpperCase() },
    { forkedFromAgentMachineId: "another" },
    { createdBy: undefined },
    { createdBy: "agent" }
  ]) {
    const f = fork()
    setSession(f, patch)
    assert.equal(target(f), undefined)
    assert.ok(!conversation(f.expected, f.detail).lines.some((line) => line.forked))
  }
  const f = fork()
  f.detail.session.forkedFromAgentId = "other"
  assert.equal(target(f), undefined)
})

test("uncertain, annotated and message-like markers fail closed", () => {
  for (const patch of [
    { messageId: "user" },
    { origin: undefined },
    { origin: "event" },
    { role: "assistant" },
    { hasDetails: true },
    { text: "User input" },
    { updatedAt: "later" },
    { meta: { hidden: true } },
    { attribution: {} },
    { initiatedBy: "agent" },
    { attachments: [{}] },
    { sequence: 9 },
    { phase: "final" },
    { textResource: {} },
    { turnId: "from-agent" },
    { isGenerating: true },
    { stopReason: "cancelled" }
  ]) {
    const f = fork()
    Object.assign(f.detail.items[2], patch)
    mirrorTranscript(f.detail)
    assert.equal(target(f), undefined, JSON.stringify(patch))
  }
})

for (const moved of [false, true]) {
  test(
    "a confirmed local fork " +
      (moved
        ? "loses Send when its parent changes"
        : "accepts an explicit new prompt exactly once"),
    async (t) => {
      const { home, pages, detail, prompts } = await managedServer(t)
      const page = { navigation: pages.get("/v1/navigation"), detail }
      setSession(page, linkage)
      addMarker(page)
      const client = await managedClient(home, "interactive")
      t.after(() => client.close())
      const opened = await client.open(sessionId)
      assert.ok(opened.ticket)
      assert.equal(opened.lines.at(-1).forked, true)
      if (moved) setSession(page, { forkedFromAgentId: "different" })
      const request = {
        session: sessionId,
        ticket: opened.ticket,
        text: "Continue here",
        files: [],
        retry: false
      }
      assert.equal(await client.submit(request), moved ? "blocked" : "accepted")
      await client.submit(request)
      assert.deepEqual(
        prompts.map((p) => p.text),
        moved ? [] : ["Continue here"]
      )
    }
  )
}

test("live turn controls follow a verified user fork only while both snapshots agree", () => {
  const f = fork()
  const { items } = f.detail
  const [input, answer] = items
  items.push({ ...input, id: "follow", sequence: 4, messageId: "new-user", createdAt: later })
  items.push({
    ...answer,
    id: "reply",
    sequence: 5,
    text: "",
    isGenerating: true,
    createdAt: later,
    startedAt: later,
    turnId: "new-turn"
  })
  mirrorTranscript(f.detail)
  setSession(f, { sidebarState: "inProgress", workingStartedAt: later })
  const resolve = () => runningTurn(f.expected, f.navigation, f.detail)
  const a = resolve()
  assert.ok(a)
  f.detail.session.forkedFromAgentId = "other"
  assert.equal(resolve(), undefined)
  setSession(f, { forkedFromAgentId: "other" })
  assert.ok(resolve() && resolve() !== a)
  setSession(f, { forkedFromAgentMachineId: "remote" })
  assert.equal(resolve(), undefined)
})
