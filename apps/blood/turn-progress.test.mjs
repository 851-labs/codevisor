import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, createdAt, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { startTurn } from "./queue-fixture.mjs"
import { progressServer } from "./turn-progress-fixture.mjs"
import { TurnProgress } from "./turn-progress.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const started_ms = Date.parse(createdAt)
const reading = { kind: "read", text: "Reading a file" }
const finished = { kind: "read", text: "Read a file" }
const note = {
  kind: "commentary",
  text: "I’m checking how the sidebar changes between light and dark mode."
}

async function openFixture(t, options = {}, access = "interactive") {
  const server = await progressServer(t, options)
  const client = await managedClient(server.home, access)
  t.after(() => client.close())
  return { ...server, client, poll: () => client.open(sessionId) }
}

for (const mode of ["read-only", "interactive"]) {
  test(
    mode + " chat tracks one tool, a progress note and a single final answer",
    posixOnly,
    async (t) => {
      const { advance, poll, counts, requests, client } = await openFixture(t, {}, mode)
      const first = await poll()
      assert.deepEqual(first.progress, { started_ms, steps: [reading] })
      assert.equal(first.following, true)
      assert.equal(first.lines.length, 1)
      assert.equal(Boolean(first.stop_ticket), mode === "interactive")
      assert.deepEqual((await poll()).progress, first.progress)
      assert.equal(counts.details, 1)

      advance("commentary")
      const second = await poll()
      assert.ok(second.cursor > first.cursor)
      assert.deepEqual(second.progress, { started_ms, steps: [finished, note] })
      assert.deepEqual(second.lines, first.lines)
      assert.equal(counts.details, 2)
      assert.doesNotMatch(
        JSON.stringify(second.progress),
        /SidebarTheme|aurora-commentary|tool:|stateRevision/
      )

      advance("final")
      const final = await poll()
      assert.equal(final.progress, undefined)
      assert.equal(final.lines.length, mode === "interactive" ? 2 : 1)
      assert.equal(final.following, true)
      if (mode === "interactive") assert.equal(final.lines.at(-1).streaming, true)

      advance("settled")
      const settled = await poll()
      assert.equal(settled.progress, undefined)
      assert.equal(settled.lines.length, 2)
      assert.equal(settled.following, mode === "interactive" ? false : undefined)
      assert.match(settled.lines.at(-1).text, /pale gray/)
      assert.equal(counts.details, 2)
      const worked = await client.open(settled.lines.at(-1).detail)
      assert.equal(worked.ok, true)
      assert.equal(
        worked.steps.some((step) => step.text === note.text),
        true
      )
      assert.equal(counts.details, 3)
      assert.equal(
        requests.every((route) => route.startsWith("GET ")),
        true
      )
    }
  )
}

test(
  "a changed revision or cursor never splices activity into an old answer",
  posixOnly,
  async (t) => {
    const { poll, counts } = await openFixture(t, {
      details(body) {
        switch (counts.details) {
          case 1:
            body.eventCursor++
            break
          case 2:
            body.eventCursor--
            break
          case 3:
            body.revision++
            break
          case 4:
            body.itemId = "other"
            break
          case 5:
            body.sessionId = "other"
            break
          case 6:
            return { status: 206, body }
          case 7:
            return { status: 503, body: {} }
        }
        return { status: 200, body }
      }
    })
    for (let i = 0; i < 7; i++) {
      const page = await poll()
      assert.equal(page.ok, true)
      assert.equal(page.following, true)
      assert.equal(page.progress, undefined)
    }
    assert.deepEqual((await poll()).progress.steps, [reading])
    assert.equal(counts.details, 8)
  }
)

test("durable plan changes do not re-read unchanged tool details", posixOnly, async (t) => {
  const { detail, poll, counts } = await openFixture(t)
  const first = { content: "Review the sidebar", status: "completed", priority: "medium" }
  const next = { content: "Compare colors", status: "pending", priority: "high" }
  detail.sessionPlan = { entries: [first, next] }
  assert.deepEqual((await poll()).progress.plan, { completed: 1, total: 2, current: next.content })
  next.status = "completed"
  detail.eventCursor++
  assert.deepEqual((await poll()).progress, { started_ms, steps: [reading] })
  assert.equal(counts.details, 1)
  next.status = "in_progress"
  detail.eventCursor++
  detail.items.at(-1).hasDetails = false
  assert.deepEqual((await poll()).progress, {
    started_ms,
    steps: [],
    plan: { completed: 1, total: 2, current: next.content }
  })
  assert.equal(counts.details, 1)
})

function sample() {
  const state = chat()
  startTurn(state)
  const item = state.detail.items.at(-1)
  Object.assign(item, { hasDetails: true, text: "" })
  mirrorTranscript(state.detail)
  const copy = state.detail.conversation.at(-1)
  const { expected, navigation, detail } = state
  const args = [expected, navigation, detail]
  return { ...state, item, copy, args }
}

test("only an identified generating assistant may request activity", async () => {
  const reads = []
  const progress = new TurnProgress((path) => reads.push(path))
  for (const change of [
    ({ item }) => {
      item.isGenerating = false
    },
    ({ item }) => {
      item.hidden = true
    },
    ({ item }) => {
      item.stopReason = "cancelled"
    },
    ({ item }) => {
      item.hasDetails = false
    },
    ({ item }) => {
      item.turnId = ""
    },
    ({ item }) => {
      item.revision = -1
    },
    ({ item }) => {
      item.role = "user"
    },
    ({ item, copy }) => {
      item.text = copy.text = "final"
      item.phase = "final"
    },
    ({ copy }) => {
      copy.text = "different"
    },
    ({ copy }) => {
      copy._meta = { private: true }
    },
    ({ navigation }) => {
      navigation.sessions[0].agentSessionId = "replacement"
    },
    ({ navigation }) => {
      navigation.checkouts[0].path += "-other"
    },
    ({ detail }) => {
      detail.session._meta = { private: true }
    },
    ({ navigation }) => {
      navigation.sessions[0].metadata = { visible: false }
    },
    ({ detail }) => {
      detail.pendingQuestion = {}
    },
    ({ detail }) => {
      detail.session.actionRequired = true
    },
    ({ detail }) => {
      detail.hasNewer = true
    },
    ({ detail }) => {
      delete detail.conversation
    },
    ({ detail }) => {
      detail.session.isBot = true
    },
    ({ detail }) => {
      detail.items[0].isGenerating = true
    },
    ({ detail }) => {
      detail.items[0].sessionId = "elsewhere"
    }
  ]) {
    const state = sample()
    change(state)
    assert.equal(await progress.latest(...state.args), undefined)
    assert.deepEqual(reads, [], String(change))
  }
  const state = sample()
  await progress.latest(...state.args)
  assert.deepEqual(reads, [
    "sessions/" + sessionId + "/transcript/" + state.item.id + "/details?after=latest"
  ])
})

test("a settled page supersedes a delayed details read", async () => {
  const pending = Promise.withResolvers()
  const { args, item, detail } = sample()
  const progress = new TurnProgress(() => pending.promise)
  const stale = progress.latest(...args)
  const payload = {
    sessionUpdate: "tool_call",
    statePosition: 1,
    stateRevision: 1,
    isSnapshot: true,
    toolCallId: "call",
    status: "pending",
    kind: "read"
  }
  const data = {
    itemId: item.id,
    revision: item.revision,
    eventCursor: detail.eventCursor,
    entries: [{ key: "tool:call", position: 1, revision: 1, payload }]
  }
  const current = structuredClone(detail)
  current.items.at(-1).isGenerating = false
  assert.equal(await progress.latest(args[0], args[1], current), undefined)
  pending.resolve(data)
  assert.equal(await stale, undefined)
  assert.deepEqual((await progress.latest(...args)).steps, [reading])
})

test(
  "unclassified preamble stays private without displacing an independent public status",
  posixOnly,
  async (t) => {
    const { poll, detail } = await openFixture(t)
    detail.items.at(-1).text = "Private preparation"
    mirrorTranscript(detail)
    const page = await poll()
    assert.deepEqual(page.progress, { started_ms, steps: [reading] })
    assert.doesNotMatch(JSON.stringify(page), /Private preparation/)
  }
)
