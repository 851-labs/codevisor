import assert from "node:assert/strict"
import { test } from "node:test"

import { readActivity } from "./activity.mjs"

const route = "work:chat:turn:17"

test("activity keeps complete public notes in order and leaves the final answer out", async () => {
  const named = storedNote(2, "  Checking 🌱 seeds.  ", "planning")
  const unnamed = storedNote(5, "Reading notes.")
  const answer = storedNote(9, "Done.", "answer")
  answer.payload.phase = "final"

  assert.deepEqual(await activity([named, unnamed, answer]), {
    route,
    ok: true,
    steps: [
      { kind: "commentary", text: "Checking 🌱 seeds." },
      { kind: "commentary", text: "Reading notes." }
    ],
    truncated: false
  })
})

test("public assistant metadata and a shared user audience allow inline commentary", async () => {
  const entry = note(3, "Checking notes.")
  entry.visible = true
  entry.meta = { role: "assistant", audience: ["user"] }
  entry.metadata = { visibility: "public", hidden: false }
  entry.payload.role = "assistant"
  entry.payload._meta = { visibility: "public", private: false }
  entry.payload.annotations = { audience: ["assistant", "user"], priority: 0.5 }

  const { steps } = await activity([entry])
  assert.deepEqual(steps, [{ kind: "commentary", text: "Checking notes." }])
})

for (const [reason, restrictions] of Object.entries({
  hidden: [
    { hidden: true },
    { isHidden: true },
    { visible: false },
    { isVisible: false },
    { annotations: { audience: ["user"], hidden: true } }
  ],
  nonpublic: [
    { private: true },
    { isPrivate: true },
    { visibility: "private" },
    { visibility: "internal" },
    { channel: "analysis" },
    { role: "system" },
    { speaker: "user" },
    { sender: "tool" },
    { isBot: true },
    { botId: "bot" },
    { compaction: "completed" }
  ],
  attributed: [
    { origin: "event" },
    { origin: "fork" },
    { attribution: { kind: "app", viewId: "view", plugin: "garden" } },
    { sentByAgentId: "helper" },
    { sentByAgentMachineId: "remote" }
  ],
  "agent-only": [
    { parentToolCallId: "helper" },
    { codevisorSubagent: { taskId: "helper" } },
    { audience: ["assistant"] },
    { annotations: { audience: ["assistant"] } }
  ],
  "without a valid user audience": [
    { audience: [] },
    { audience: ["user", "tool"] },
    { annotations: { priority: 1 } }
  ],
  incomplete: [{ isSnapshot: false }, { partial: true }, { truncated: true }],
  "restricted in nested metadata": [
    { visible: true, metadata: { isHidden: true } },
    { _meta: { visibility: "public" }, meta: { visibility: "private" } },
    { meta: { visibility: "public" }, _meta: { codevisorSubagent: { taskId: "helper" } } },
    { metadata: { sentByAgentId: "helper" } },
    { _meta: { attribution: { kind: "app", viewId: "view", plugin: "garden" } } },
    { audience: ["user"], meta: { audience: ["assistant"] } },
    { _meta: { annotations: { audience: ["assistant"] } } },
    { metadata: { phase: "analysis" } }
  ]
})) {
  for (const level of ["entry", "payload"]) {
    test(`activity omits commentary when the ${level} is ${reason}`, async () => {
      for (const fields of restrictions) {
        const entry = note(3, "Checking notes.")
        const target = level === "entry" ? entry : entry.payload
        Object.assign(target, structuredClone(fields))

        const { steps } = await activity([entry, note(6, "Reading files.")])
        const expected = [{ kind: "commentary", text: "Reading files." }]
        assert.deepEqual(steps, expected, JSON.stringify(fields))
      }
    })
  }
}

test("a restriction on either the entry or payload overrides public metadata", async () => {
  const privateEntry = storedNote(2, "Checking seeds.", "plan")
  privateEntry.visibility = "private"
  privateEntry.payload.visibility = "public"
  const privatePayload = storedNote(5, "Reading notes.", "read")
  privatePayload._meta = { audience: ["user"] }
  privatePayload.payload._meta = { audience: ["assistant"] }
  const shared = storedNote(8, "Comparing seeds.", "compare")
  shared.visibility = "public"
  shared.payload._meta = { audience: ["user"] }

  const { steps } = await activity([privateEntry, privatePayload, shared])
  assert.deepEqual(steps, [{ kind: "commentary", text: "Comparing seeds." }])
})

test("hidden tags suppress the whole note even after a public prefix", async () => {
  const entries = [
    note(2, "Checking. <codevisor-event>internal</codevisor-event>"),
    note(3, "Reading. &amp;lt; / CoDeViSoR-quote&gt;"),
    note(4, "Comparing 2 < 3.")
  ]
  const { steps } = await activity(entries)
  assert.deepEqual(steps, [{ kind: "commentary", text: "Comparing 2 < 3." }])
})

test("a text resource cannot make a partial preview or a private note public", async () => {
  const preview = storedNote(2, "Checking notes.", "plan")
  preview.payload.text = "Checking"
  const hidden = storedNote(5, "Reading files.", "read")
  hidden.payload.detailResource.metadata = { hidden: true }
  const restricted = storedNote(8, "Comparing files.", "compare")
  restricted.payload.detailResource.fields[0].annotations = { audience: ["assistant"] }

  const { steps } = await activity([preview, hidden, restricted])
  assert.deepEqual(steps, [])
})

test("activity keeps the agent summary and omits the subagent's commentary", async () => {
  const agent = {
    key: "tool:helper",
    position: 2,
    revision: 8,
    payload: {
      sessionUpdate: "tool_call",
      chatItemId: "turn",
      toolCallId: "helper",
      isSnapshot: true,
      statePosition: 2,
      stateRevision: 8,
      kind: "agent",
      title: "Check notes",
      status: "completed"
    }
  }
  const child = storedNote(4, "Reading as the helper.", "progress", "helper")
  const { steps } = await activity([agent, child, note(9, "Reviewing the findings.")])
  assert.deepEqual(steps, [
    {
      kind: "agent",
      text: "Ran an agent",
      failed: false,
      labels: [{ text: "Check notes", failed: false }]
    },
    { kind: "commentary", text: "Reviewing the findings." }
  ])
})

function activity(entries) {
  const reply = { route: "chat", ok: true, lines: [{ user: false, text: "Done.", detail: route }] }
  const page = { itemId: "turn", revision: 17, eventCursor: 24, entries }
  return readActivity(route, reply, () => page)
}

function note(position, text) {
  return {
    position,
    payload: {
      sessionUpdate: "agent_message_patch",
      chatItemId: "turn",
      phase: "commentary",
      offset: 0,
      totalLength: text.length,
      text
    }
  }
}

function storedNote(position, text, messageId, parentToolCallId) {
  const key = messageId ? `message:${parentToolCallId ?? ""}:${messageId}` : "text:" + position
  const revision = position + 1
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: text.length * 2,
    pageCount: 1,
    generation: 0,
    revision
  }
  const { payload } = note(position, text)
  if (parentToolCallId) payload.parentToolCallId = parentToolCallId
  return {
    key,
    position,
    revision,
    payload: {
      ...payload,
      messageId: messageId ?? key,
      generation: 0,
      statePosition: position,
      stateRevision: revision,
      detailResource: { itemId: "turn", entryKey: key, fields: [field] }
    }
  }
}
