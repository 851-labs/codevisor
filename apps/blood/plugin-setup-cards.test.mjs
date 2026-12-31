import assert from "node:assert/strict"
import { test } from "node:test"

import { botActivity, insertBotEvents } from "./bot-events.mjs"
import { conversation } from "./conversation.mjs"
import { chat, createdAt, messageId, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { pluginSetupRows } from "./plugin-setup-cards.mjs"
import { bundled } from "./settings-plugins-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const id = "plugin-setup:42000000-bbbb-4000-8000-012345678901"
const catalog = "dev.example/issues"
const machine = "local"
const get = () => assert.fail("unexpected discovery")
const title = "Issues"
const summary = "Track issues."
const target = { machine, server: "", catalog, title }
const expectedCard = { id, title, summary, target }
const request = {
  plugin: catalog,
  catalogId: catalog,
  publisher: "dev.example",
  name: title,
  description: summary + " Share your priorities.",
  reason: "Look for similar reports",
  auth: "fields",
  capabilities: bundled().capabilities,
  machine: { id: machine, name: "Studio" }
}
const pending = { id, state: "pending", request }

function transcript(fields = {}) {
  const { expected, detail } = chat()
  const item = {
    id: messageId,
    role: "assistant",
    sessionId,
    sequence: 1,
    createdAt,
    phase: "final",
    text: "",
    isGenerating: false,
    pluginSetups: [pending],
    ...fields
  }
  detail.items = [item]
  mirrorTranscript(detail)
  return { expected, detail, item }
}

function lines({ detail, expected }) {
  const setups = pluginSetupRows(detail, expected.id, expected.serverId)
  return conversation(expected, detail, { setups }).lines
}

test("setup can arrive by itself before an answer finishes and never creates a pending question", () => {
  for (const isGenerating of [false, true]) {
    const value = transcript({ isGenerating })
    const result = lines(value)
    assert.equal(result.length, 1)
    assert.deepEqual(result[0].setups, [expectedCard])
    assert.equal(!!result[0].streaming, isGenerating)
    assert.doesNotMatch(
      JSON.stringify(result),
      /capabilities|private|reports|Studio|question|priorities/
    )
  }
})

test("connected cards are inert and the original description takes precedence", () => {
  const value = transcript({ text: "Ready", pluginSetups: [{ ...pending, state: "connected" }] })
  const [row] = lines(value)
  assert.equal(row.text, "Ready")
  assert.deepEqual(row.setups, [{ id, title, summary, connected: true }])
})

test("installed plugins allow custom and catalog targets without projecting capabilities", () => {
  const server = "runner-1"
  for (const auth of ["none", "oauth2", "mcpOAuth", "fields"]) {
    for (const catalogId of [catalog, undefined]) {
      const setup = {
        ...pending,
        request: {
          ...request,
          plugin: server,
          serverId: server,
          catalogId,
          auth,
          description: undefined
        }
      }
      const [row] = lines(transcript({ pluginSetups: [setup] }))
      assert.deepEqual(row.setups, [
        {
          id,
          title,
          summary: request.reason,
          target: { ...target, catalog: catalogId ?? "", server }
        }
      ])
    }
  }
})

test("private or conflicting cards cannot add a setup action, even when a valid answer is visible", () => {
  for (const change of [
    { private: true },
    { extra: "text" },
    { id: "other" },
    { state: "ready" },
    { request: null },
    ...[
      { auth: "other" },
      { name: "<codevisor-event>" },
      { name: "secret=mytoken" },
      { name: "http://test.invalid" },
      { machine: { ...request.machine, id: "another" } },
      { machine: null },
      { plugin: "other" },
      { catalogId: "a/..", plugin: "a/.." },
      { catalogId: "../foo", plugin: "../foo" },
      { serverId: "bad?" },
      { isHidden: true },
      { capabilities: {} },
      { cookie: "bad" }
    ].map((changeRequest) => ({ request: { ...request, ...changeRequest } }))
  ]) {
    const value = transcript({ text: "Hi", pluginSetups: [{ ...pending, ...change }] })
    const [row] = lines(value)
    assert.equal(row.text, "Hi")
    assert.equal(row.setups, undefined, JSON.stringify(change))
  }
  const value = transcript({ text: "Hi" })
  value.detail.conversation[0].pluginSetups = [{ ...pending, state: "connected" }]
  assert.equal(lines(value)[0].setups, undefined)
  assert.equal(lines(transcript({ pluginSetups: [pending, pending] })).length, 0)
  assert.equal(lines(transcript({ private: true })).length, 0)
})

test("summary filtering excludes secret fields, hidden events and URLs", () => {
  for (const unsafe of [
    "Authorization: Bearer abc",
    "<codevisor-event>other</codevisor-event>",
    "https://test.invalid/?key=value",
    "hidden\u202e"
  ]) {
    const setup = { ...pending, request: { ...request, description: unsafe, reason: unsafe } }
    const [row] = lines(transcript({ pluginSetups: [setup] }))
    assert.equal(row.setups[0].summary, "")
  }
})

test("personal bots show chronological setup actions without private working text or extra reads", async () => {
  const owner = { session: sessionId, server: machine }
  const { item } = transcript({ text: "Private working text" })

  const events = await botActivity(owner, { items: [item] }, get)
  const rows = insertBotEvents(events, [], [], false)
  assert.deepEqual(rows, [
    { message: "setup:" + item.id, user: false, text: "", setups: [expectedCard] }
  ])
  for (const changed of [{ private: true }, { role: "user" }, { sessionId: "another" }]) {
    assert.deepEqual(await botActivity(owner, { items: [{ ...item, ...changed }] }, get), [])
  }
  assert.deepEqual(await botActivity({ ...owner, server: "other" }, { items: [item] }, get), [])
})

for (const mode of ["interactive", "read-only"]) {
  test(
    mode +
      " projects current, historical and resolved plugin requests without any provider actions",
    { skip: process.platform === "win32" },
    async (t) => {
      const server = await historyServer(t)
      server.items.at(-1).pluginSetups = [pending]
      const olderId = id.slice(0, -1) + "2"
      server.items[43].pluginSetups = [{ ...pending, id: olderId }]
      server.refresh()
      const client = await managedClient(server.home, mode)
      t.after(() => client.close())
      const page = await client.open(sessionId)
      assert.deepEqual(page.lines.at(-1).setups, [expectedCard])
      const older = await client.open("history:" + sessionId + ":" + page.before)
      assert.equal(older.lines.find((row) => row.position === 43)?.setups[0].id, olderId)
      server.items.at(-1).pluginSetups = [{ ...pending, state: "connected" }]
      server.refresh()
      const next = await client.open(sessionId)
      assert.deepEqual(next.lines.at(-1).setups, [{ id, title, summary, connected: true }])
      assert.deepEqual(
        server.requests.filter((row) => /plugins|mcps/.test(row)),
        []
      )
    }
  )
}
