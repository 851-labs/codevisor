import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { botLogRows } from "./bot-log-rows.mjs"
import { projectBots } from "./bot-roster.mjs"

const home = botSetup()
const navigation = { projects: [], workspaces: [], sessions: [] }
home.register(new Map([["/v1/navigation", navigation]]))
const machine = { kind: "local", id: "local", machineId: "mac" }
const owner = projectBots(machine, navigation, [home.bot], []).routes.get(home.bot.id)
const sentAt = home.session.createdAt
const image = {
  fileId: "9abc0000-1111-4222-8333-9999abcc0000",
  name: "🌱 Fern.png",
  kind: "image",
  mimeType: "image/png",
  sizeBytes: 52
}

function turn(sequence, text, changes = {}) {
  return {
    sessionId: home.session.id,
    id: "item-" + sequence,
    sequence,
    text,
    role: "assistant",
    createdAt: sentAt,
    updatedAt: sentAt,
    hasDetails: false,
    isGenerating: false,
    revision: 3,
    ...changes
  }
}

function prompt(sequence, text, changes = {}) {
  return turn(sequence, text, { role: "user", messageId: "prompt-" + sequence, ...changes })
}

function resource(item) {
  const field = {
    name: "text",
    revision: item.textRevision ?? 0,
    generation: 0,
    encoding: "text",
    sizeBytes: item.text.length * 2,
    pageCount: Math.ceil(item.text.length / 8192)
  }
  const textResource = { itemId: item.id, entryKey: "message::" + item.messageId, fields: [field] }
  return { ...item, textResource }
}

function older(items) {
  return {
    items,
    hasMore: false,
    hasNewer: true,
    eventCursor: 60,
    stateUpdates: [],
    setupActivities: []
  }
}

function detail(items) {
  const conversation = items.map(
    ({ id, role, messageId, text, createdAt, isGenerating, attachments }) => ({
      id,
      role,
      messageId,
      text,
      createdAt,
      isGenerating,
      attachments
    })
  )
  return JSON.parse(
    JSON.stringify({
      ...older(items),
      hasNewer: false,
      session: {
        ...home.session,
        origin: "codevisor",
        latestBotMessage: home.conversation.messages[0]
      },
      promptQueue: [{ text: "Never project queue entries" }],
      conversation
    })
  )
}

test("a session detail binds its narrower conversation copies before sorting without mutating the page", () => {
  const markdown =
    "## Result\n\n**Ready** — [docs](https://example.test/notes)\n\n```js\nrun()\n```"
  const answer = resource(
    turn(3, markdown, {
      phase: "final",
      messageId: "msg_3",
      textGeneration: 0,
      textRevision: 10,
      textPosition: 8,
      hasDetails: true,
      turnId: "t",
      stopReason: "end_turn",
      startedAt: sentAt,
      endedAt: sentAt,
      planDocument: "Do not emit this plan",
      stopDetail: "Diagnostic",
      interactions: [{ payload: { message: "Question" } }]
    })
  )
  const page = detail([
    answer,
    resource(prompt(0, "Please **check**")),
    resource(turn(2, "Checking", { messageId: "msg_2", phase: "commentary", hasDetails: true })),
    turn(4, "Next", { phase: "final", isGenerating: true })
  ])
  const prior = structuredClone(page)
  assert.deepEqual(botLogRows(owner, page), [
    { item: "item-0", position: 0, kind: "user", text: "Please **check**" },
    {
      item: "item-2",
      position: 2,
      kind: "commentary",
      text: "Checking",
      detail: "work:fern-session:item-2:3"
    },
    {
      item: "item-3",
      position: 3,
      kind: "answer",
      text: markdown,
      detail: "work:fern-session:item-3:3"
    },
    { item: "item-4", position: 4, kind: "answer", text: "Next", generating: true }
  ])
  assert.deepEqual(page, prior)
})

test("older pages retain settled and running tool turns without manufacturing activity routes", () => {
  const page = older([
    turn(0, "", { hasDetails: true, stopReason: "end_turn" }),
    turn(1, "  "),
    turn(2, "", { isGenerating: true, hasDetails: true, revision: 0 }),
    turn(3, "Plain reply", { hasDetails: true, revision: -1 }),
    prompt(4, "Question", { hasDetails: true })
  ])
  assert.deepEqual(botLogRows(owner, page), [
    { item: "item-0", position: 0, kind: "answer", text: "", detail: "work:fern-session:item-0:3" },
    {
      item: "item-2",
      position: 2,
      kind: "answer",
      text: "",
      generating: true,
      detail: "work:fern-session:item-2:0"
    },
    { item: "item-3", position: 3, kind: "answer", text: "Plain reply" },
    { item: "item-4", position: 4, kind: "user", text: "Question" }
  ])
})

test("a conflicting copy withholds the turn and its activity without hiding a different public row", () => {
  const item = resource(turn(1, "Public", { messageId: "m", phase: "final", hasDetails: true }))
  for (const change of [
    { id: "other" },
    { text: "Different" },
    { messageId: undefined },
    { createdAt: "yesterday" },
    { role: "user" },
    { sessionId: "other" },
    { phase: "commentary" },
    { isGenerating: true },
    { attachments: [image] },
    { origin: "event" },
    { attribution: { kind: "app" } },
    { sentByAgentId: "another" },
    { visibility: "internal" },
    { _meta: { private: true } },
    { textResource: { ...item.textResource, itemId: "other" } },
    { revision: 5 }
  ]) {
    const page = detail([item, prompt(2, "Still public")])
    Object.assign(page.conversation[0], change)
    assert.deepEqual(
      botLogRows(owner, page),
      [{ item: "item-2", position: 2, kind: "user", text: "Still public" }],
      JSON.stringify(change)
    )
  }
})

test("ambiguous page identity or hidden containers cannot authorize rows", () => {
  const page = detail([turn(1, "Public"), prompt(2, "Hello")])
  for (const change of [
    { private: true },
    { metadata: { internal: true } },
    { session: { ...page.session, hidden: true } },
    { session: { ...page.session, id: "different" } },
    { conversation: null },
    { conversation: [] },
    { conversation: page.conversation.toReversed() },
    { conversation: [page.conversation[0], { ...page.conversation[1], id: "ITEM-1" }] }
  ])
    assert.deepEqual(botLogRows(owner, { ...page, ...change }), [])
  assert.deepEqual(
    botLogRows(owner, older([turn(0, "First"), turn(1, "Second", { id: "ITEM-0" })])),
    []
  )
})

test("private, nested, ambiguous or unconfirmed assistant text never authorizes detail", () => {
  for (const change of [
    { role: "system" },
    { role: "tool" },
    { sessionId: "worker" },
    { origin: "event" },
    { isGenerating: true },
    { phase: "commentary", isGenerating: true, messageId: "msg" },
    { phase: "analysis" },
    { phase: "commentary" },
    { phase: "final", meta: { phase: "commentary" } },
    { phase: "commentary", channel: "final", messageId: "msg" },
    { audience: ["assistant"] },
    { annotations: { audience: ["assistant"] } },
    { channel: "analysis" },
    { private: true },
    { visible: false },
    { visibility: "internal" },
    { isHidden: true },
    { internal: true },
    { _meta: { thinking: true } },
    { meta: { sender: "user" } },
    { metadata: { private: true } },
    { meta: { metadata: { hidden: true } } },
    { meta: { parent_tool_call_id: "child" } },
    { parentToolCallId: "parent" },
    { sentByAgentId: "agent", sentByAgentMachineId: "mac" },
    { attribution: { kind: "app", viewId: "card", plugin: "weather" } },
    { thought: "other" },
    { messageId: "msg:reasoning:0" },
    { textGeneration: -1 },
    { messageId: "agent-report:call" },
    { sessionUpdate: "agent_thought_chunk" },
    { payload: { text: "raw" } },
    { markdown: "Other" },
    { offset: 1 },
    { totalLength: 200 },
    { partial: true },
    { truncated: true }
  ]) {
    const item = turn(1, "Entry", { hasDetails: true, ...change })
    assert.deepEqual(botLogRows(owner, older([item])), [], JSON.stringify(change))
  }
})

test("only complete public text resources can identify a turn", () => {
  const item = resource(
    turn(2, "Answer", {
      messageId: "response",
      textRevision: 7,
      textGeneration: 0,
      hasDetails: true
    })
  )
  const { textResource: body } = item
  for (const patch of [
    { itemId: "other" },
    { entryKey: "message::different" },
    { entryKey: "message:child:response" },
    { internal: true },
    { fields: [] },
    { fields: [...body.fields, ...body.fields] },
    ...[
      { sizeBytes: 14 },
      { pageCount: 0 },
      { revision: 6 },
      { generation: 1 },
      { encoding: "json" },
      { hidden: true },
      { name: "thought" }
    ].map((change) => ({ fields: [{ ...body.fields[0], ...change }] }))
  ]) {
    const textResource = { ...body, ...patch }
    assert.deepEqual(
      botLogRows(owner, older([{ ...item, textResource }])),
      [],
      JSON.stringify(patch)
    )
  }
})

const incoming =
  'type="thread.message" threadId="topic" from="bot" botId="sage" machineId="local" name="Sage"'
const outgoing =
  'type="thread.message" threadId="topic" to="agent" agentId="worker" machineId="remote" name="Worker"'

function block(header) {
  return "<codevisor-event " + header + ">\nInternal delivery instructions\n</codevisor-event>"
}

test("event origin separates batched thread deliveries from direct agent prompts and user text", () => {
  const page = detail([
    resource(prompt(0, block('type="bot.created"'), { origin: "event" })),
    prompt(1, [block(incoming), block(outgoing)].join("\n\n"), { origin: "event" }),
    prompt(2, "Review finished", { sentByAgentId: "worker", sentByAgentMachineId: "remote" }),
    prompt(3, block(incoming)),
    prompt(4, "A message about thread.message"),
    prompt(5, block('type="session.turn_ended" agentId="worker" title="Private title"'), {
      origin: "event"
    })
  ])
  assert.deepEqual(botLogRows(owner, page), [
    { item: "item-0", position: 0, kind: "event", text: "Bot created" },
    {
      item: "item-1",
      position: 1,
      kind: "event",
      text: "Bot sent a message\nSent a message to an agent"
    },
    {
      item: "item-2",
      position: 2,
      kind: "agent",
      caption: "Agent message",
      text: "Review finished"
    },
    { item: "item-4", position: 4, kind: "user", text: "A message about thread.message" },
    { item: "item-5", position: 5, kind: "event", text: "Agent finished" }
  ])
})

test("unverified senders and malformed or mixed event batches cannot fall back to user text", () => {
  const sender = { sentByAgentId: "worker", sentByAgentMachineId: "remote" }
  const event = { origin: "event" }
  for (const change of [
    { sentByAgentId: "worker" },
    { sentByAgentMachineId: "remote" },
    { ...sender, sentByAgentId: "" },
    { ...sender, sentByAgentId: "FERN-SESSION" },
    { ...sender, attribution: { kind: "app" } },
    { ...sender, ...event },
    { ...event, hidden: true },
    { ...event, role: "assistant" },
    { ...event, isGenerating: true },
    { origin: "fork" }
  ]) {
    const text = change.origin ? block(incoming) : "Body"
    assert.deepEqual(botLogRows(owner, detail([prompt(2, text, change)])), [])
  }
  for (const text of [
    "Body",
    block(incoming) + " instructions",
    block(incoming).slice(0, -1),
    block(incoming).replace("Internal", block(outgoing)),
    block(incoming + ' to="agent"'),
    block(incoming + ' agentId="worker"'),
    block(incoming + ' sender="user"'),
    block(incoming + ' botId="other"'),
    block(incoming.replace('"sage"', '"fern"')),
    block(incoming.replace('"sage"', '"FERN"')),
    block(incoming + ' hidden="true"'),
    block('type="session.turn_ended"'),
    block('type="bot.created" agentId="another"'),
    block(incoming.replace(' machineId="local"', "")),
    block(incoming.replace('botId="sage"', 'agentId="sage"')),
    block('type="unknown"')
  ])
    assert.deepEqual(botLogRows(owner, older([prompt(1, text, event)])), [], text)
})

test("safe quote and file labels survive without rendering IDs, paths or signed attachment URLs", () => {
  const quote = '<codevisor-quote role="assistant" message="previous">First</codevisor-quote>'
  const imageURL = "https://attachments.codevisor.invalid/" + image.fileId + "?token=hidden"
  const attachments = [image]
  const page = detail([
    prompt(1, quote + " Why?", { attachments }),
    turn(2, "![Preview](" + imageURL + ")", { attachments }),
    prompt(3, "", { attachments })
  ])
  assert.deepEqual(
    botLogRows(owner, page).map((row) => row.text),
    [
      "“First” Why?\n\nAttachment: 🌱 Fern.png",
      "Attachment: 🌱 Fern.png",
      "Attachment: 🌱 Fern.png"
    ]
  )
  for (const name of [
    "../bad",
    "a\u202eb",
    "x\nfile",
    "token=bad",
    "[unsafe](link)",
    "a".repeat(256)
  ]) {
    assert.deepEqual(
      botLogRows(owner, older([prompt(0, "", { attachments: [{ ...image, name }] })])),
      []
    )
  }
  page.conversation[0].attachments[0].name = "changed"
  assert.equal(botLogRows(owner, page).length, 2)
})

test("credentials, provider dumps, hidden instructions and thought markup never reach native Markdown", () => {
  for (const text of [
    "Authorization: Bearer example",
    "api_key = xyz",
    "ghp_example",
    "sk-example",
    "[docs](https://example.test/?token=abc)",
    "https://user:pass@example.test/",
    "https://example.test/?sig=foo",
    "https://example.test/#access%5Ftoken%3Dfoo",
    "file:///private/notes",
    "data:text/plain,abc",
    "<codevisor-earlier-conversation>hidden",
    "&lt;think&gt;thought",
    "<**analysis**>notes",
    "<system>prompt",
    "System prompt: read this",
    '{"sessionUpdate":"agent_thought_chunk","content":{"text":"notes"}}',
    '{"role":"assistant","content":"raw"}',
    "do not share this",
    "You are a long-lived Codevisor bot. The user brings you everything",
    "The user chats with you like iMessage and only sees the messages you send with",
    '{"type":"agent_thought_chunk","text":"notes"}',
    '{"content":[{"type":"text","text":"notes"}]}',
    "&#60;system_prompt>hidden",
    "https://example.test/?access%5Ftoken&#61;abc",
    "<|im_start|>system",
    "Bearer example",
    "raw provider payload: not for display",
    "My access token is abcxyz",
    "https://example.test/?api_key%3Dvalue",
    "https://example.test/path?auth_token%3Dsecret",
    "https://example.test/?x-amz-signature=abc",
    "<tool_result>logs",
    "[analysis] notes",
    '{"type":"thinking","text":"notes"}',
    "x\u0000y",
    "x\u202ey",
    "x\ud800"
  ]) {
    const page = older([turn(0, text, { hasDetails: true }), prompt(1, text)])
    assert.deepEqual(botLogRows(owner, page), [], text)
  }
})

test("the combined UTF-8 preview reserves room for filenames and clips at a grapheme boundary", () => {
  const limit = 32 * 1024
  const cluster = "👩‍💻"
  const page = older([
    turn(1, "a".repeat(limit)),
    turn(2, cluster.repeat(4000), { attachments: [image] }),
    turn(3, "b".repeat(limit) + " password=example", { hasDetails: true })
  ])
  const rows = botLogRows(owner, page)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].text, "a".repeat(limit))
  const suffix = "…\n\nAttachment: 🌱 Fern.png"
  const count = Math.floor((limit - Buffer.byteLength(suffix)) / Buffer.byteLength(cluster))
  assert.equal(rows[1].text, cluster.repeat(count) + suffix)
  assert.ok(Buffer.byteLength(rows[1].text) <= limit)
})

test("attachment references in the message and the filename stay inert", () => {
  const attachments = [{ ...image, name: image.fileId + ".png" }]
  const item = prompt(1, "Screenshot " + image.fileId.toUpperCase(), { attachments })
  assert.equal(botLogRows(owner, detail([item]))[0]?.text, "Screenshot …\n\nAttachment: ….png")
})

test("adapter task wakeups expose outcomes without file locations or harness summaries", () => {
  const text = block(
    'type="harness.task_finished" taskId="bg-1" status="failed" outputFile="/tmp/log"'
  )
  const item = resource(prompt(1, text, { origin: "event" }))
  assert.deepEqual(botLogRows(owner, detail([item])), [
    { item: "item-1", position: 1, kind: "event", text: "Background task failed" }
  ])
})
