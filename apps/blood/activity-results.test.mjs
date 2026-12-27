import assert from "node:assert/strict"
import { test } from "node:test"

import { readActivity } from "./activity.mjs"

const parent = "work:chat:turn:17"
const reply = { route: "chat", ok: true, lines: [{ user: false, detail: parent }] }
const block = (text) => ({ type: "content", content: { type: "text", text } })
const row = (payload, position = 0) => ({ position, payload })
const page = (entries, fields) => ({ itemId: "turn", revision: 17, entries, ...fields })
const read = (key, entries, fields) => readActivity(key, reply, () => page(entries, fields))
const skill = {
  sessionUpdate: "tool_call",
  title: "mcp__codevisor__skills",
  rawInput: { name: "garden" },
  toolCallId: "skill-1",
  status: "completed",
  content: [block("Tend the garden.")]
}
const tool = {
  sessionUpdate: "tool_call",
  title: "Read plants.txt",
  kind: "read",
  toolCallId: "read-1",
  status: "completed",
  content: [block("Basil")]
}
const execution = {
  ...tool,
  kind: "other",
  title: "mcp__codevisor__execute",
  rawInput: { description: "Check soil", code: "private script" }
}

async function loneResult(payload) {
  const entries = [row(payload)]
  const { steps } = await read(parent, entries)
  const key = steps[0].result
  assert.match(key, /^work:chat:turn:17:0:[0-9a-f]{64}$/)
  return read(key, entries)
}

async function assertOmitted(payload) {
  const { steps } = await read(parent, [row(payload)])
  const actions = steps.flatMap((step) => [step, ...(step.labels ?? [])])
  assert.deepEqual(
    actions.filter((action) => Object.hasOwn(action, "result")),
    []
  )
}

test("a lone shell call opens directly with fresh, verbatim plain text", async () => {
  const text = '  {"result":"keep","logs":["also keep"]}\t\n[guide](https://example.test)\n'
  const payload = {
    ...tool,
    kind: "execute",
    title: "Ran inspect",
    toolCallId: "call:🌱",
    serverId: "local",
    chatItemId: "turn",
    isSnapshot: true,
    statePosition: 0,
    stateRevision: 81,
    content: [block(text)],
    get rawInput() {
      return assert.fail("shell input is not a result")
    },
    get rawOutput() {
      return assert.fail("raw output is not a result")
    }
  }
  const paths = []
  const load = (key) =>
    readActivity(key, reply, (path) => {
      paths.push(path)
      return page([{ key: "tool:call:🌱", position: 0, revision: 81, payload }], {
        previousBefore: "older"
      })
    })

  const activity = await load(parent)
  const key = activity.steps[0].result
  assert.match(key, /^work:chat:turn:17:0:[a-f0-9]{64}$/)
  assert.deepEqual(activity, {
    route: parent,
    ok: true,
    steps: [{ kind: "execute", text: "Ran inspect", failed: false, labels: [], result: key }],
    truncated: true
  })
  assert.deepEqual(await load(key), { route: key, ok: true, output: text, truncated: false })
  const path = "sessions/chat/transcript/turn/details?after=latest"
  assert.deepEqual(paths, [path, path])
})

test("groups offer results only on eligible labels, including failed calls", async () => {
  const failed = { ...tool, status: "failed", content: [block("No file"), block("Try again")] }
  const pending = { ...tool, title: "Read more", toolCallId: "next", status: "pending" }
  const entries = [row(failed, 3), row(skill, 7), row(pending, 9)]
  const { steps } = await read(parent, entries)
  const [first, second] = steps[0].labels
  assert.match(first.result, /^work:chat:turn:17:3:[a-f0-9]{64}$/)
  assert.match(second.result, /^work:chat:turn:17:7:[a-f0-9]{64}$/)
  assert.deepEqual(steps, [
    {
      kind: "read",
      text: "Read 2 files and ran a tool",
      failed: true,
      labels: [
        { text: tool.title, failed: true, result: first.result },
        { text: "Read the garden skill", icon: "book", failed: false, result: second.result },
        { text: "Read more", failed: false }
      ]
    }
  ])
  assert.equal((await read(first.result, entries)).output, "No file\nTry again")
  assert.equal((await read(second.result, entries)).output, "Tend the garden.")
})

test("completed guides stop at the first hidden tag and omit all later blocks", async () => {
  const prefix = "Public instructions. ".repeat(110) + "\nExample "
  const guide = (tag) => ({
    ...skill,
    content: [block(prefix + tag + "private"), block("More text after the example")]
  })
  const entries = [row(guide("<codevisor-event>"))]
  const activity = await read(parent, entries)
  const key = activity.steps[0].result
  assert.match(key, /^work:chat:turn:17:0:[a-f0-9]{64}$/)
  assert.deepEqual(activity, {
    route: parent,
    ok: true,
    truncated: false,
    steps: [
      {
        kind: "integration",
        text: "Read the garden skill",
        icon: "book",
        failed: false,
        labels: [],
        result: key
      }
    ]
  })
  assert.deepEqual(await read(key, entries), {
    route: key,
    ok: true,
    output: prefix,
    truncated: true
  })

  const changed = [row(guide("<codevisor-event>changed"))]
  await assert.rejects(read(key, changed), /no longer available/)
  for (const tag of ["</Codevisor-quote>", "&amp;lt;codevisor-event", "<  / Codevisor-skills"]) {
    const result = await loneResult(guide(tag))
    assert.equal(result.output, prefix)
    assert.equal(result.truncated, true)
  }

  const annotated = await loneResult({
    ...guide("<codevisor-event>"),
    title: "Skill",
    rawInput: {},
    _meta: { codevisorSkill: { name: "garden", ok: true } }
  })
  assert.equal(annotated.output, prefix)
  assert.equal(annotated.truncated, true)
})

test("tagged content needs a visible prefix and a successful, named skill read", async () => {
  const content = [block("Public\n<codevisor-event>private")]
  for (const payload of [
    { ...skill, content: [block(" \n\t<codevisor-event>private")] },
    { ...skill, content: [block("\u200b<codevisor-event>private")] },
    { ...skill, content, status: "failed" },
    { ...skill, content, _meta: { codevisorSkill: { ok: false } } },
    { ...skill, content, rawInput: {} },
    { ...skill, content, title: "Read the garden skill" },
    { ...skill, content, title: "Skill", _meta: { codevisorSkill: "garden" } },
    { ...skill, content, title: "Skill", _meta: { codevisorSkill: {} } },
    { ...skill, content, title: "mcp__codevisor__execute" },
    { ...tool, content }
  ])
    await assertOmitted(payload)
})

test("Codevisor execute displays only the public result from its completion wrapper", async () => {
  const wrapper = JSON.stringify({ result: "Moist", logs: ["private log"], stack: "internal" })
  const annotation = {
    codevisorExecution: {
      state: "completed",
      description: "Check soil",
      calls: [{ path: "secret" }]
    }
  }
  for (const gateway of [
    execution,
    { ...tool, title: "execute", _meta: annotation },
    { ...tool, title: "execute", meta: annotation }
  ]) {
    const payload = {
      ...gateway,
      content: [block(wrapper), block("descriptor")],
      get rawOutput() {
        return assert.fail("only public content can supply the result")
      }
    }
    const entries = [row(payload)]
    const { steps } = await read(parent, entries)
    const key = steps[0].result
    assert.deepEqual(steps, [
      { kind: "integration", text: "Check soil", labels: [], failed: false, result: key }
    ])
    assert.deepEqual(await read(key, entries), {
      route: key,
      ok: true,
      output: "Moist",
      truncated: false
    })
  }

  const shell = { ...tool, title: "Bash", kind: "execute", content: [block(wrapper)] }
  assert.equal((await loneResult(shell)).output, wrapper)
})

test("structured execution results drop file descriptors, logs and stack frames", async () => {
  const result = {
    plants: ["Basil", { fileId: "private", name: "garden.png" }, { type: "image", data: "image" }],
    level: 0,
    status: "[ok] ready",
    logs: ["hidden"],
    stack: "secret",
    descriptors: [{ path: "private" }],
    detail: JSON.stringify({ value: "Moist", artifacts: [{ type: "artifact_ref" }] })
  }
  const content = [block(JSON.stringify({ result }))]
  const response = await loneResult({ ...execution, content })
  assert.deepEqual(JSON.parse(response.output), {
    plants: ["Basil"],
    level: 0,
    status: "[ok] ready",
    detail: "Moist"
  })

  const error = "Missing plants\n    at read (private.js:1)\nPlease retry"
  const failure = await loneResult({ ...execution, status: "failed", content: [block(error)] })
  assert.equal(failure.output, "Missing plants\nPlease retry")
})

test("partial, failed or malformed execution wrappers cannot reveal diagnostics", async () => {
  for (const text of [
    '{"result":null,"logs":["private"]}',
    '{"result":{"fileId":"private"}}',
    '{"status":"running","jobId":"private","logs":[]}',
    '{"logs":["private"]}',
    '{"result":"incomplete"',
    '{"result":"\\u001b[31mprivate"}',
    '{"result":"\\u003ccodevisor-event>private"}'
  ])
    await assertOmitted({ ...execution, content: [block(text)] })

  const content = [block('{"result":"unfinished","logs":[]}')]
  await assertOmitted({ ...execution, content, status: "failed" })
  const running = { codevisorExecution: { state: "running" } }
  await assertOmitted({ ...execution, content, _meta: running })
})

test("result reads require the displayed assistant turn and its current details page", async () => {
  const entries = [row(tool)]
  const { steps } = await read(parent, entries)
  const key = steps[0].result
  const assistant = reply.lines[0]
  const updated = { ...assistant, detail: "work:chat:turn:18" }
  for (const changed of [
    { ok: false },
    { route: "other" },
    { lines: [] },
    { lines: [updated] },
    { lines: [assistant, updated] },
    { lines: [assistant, assistant] },
    { lines: [{ ...assistant, user: true }] },
    { lines: [{ ...assistant, detail: key }] }
  ])
    await assert.rejects(
      readActivity(key, { ...reply, ...changed }, assert.fail),
      /turn is no longer available/
    )

  for (const changed of [
    { itemId: "other" },
    { sessionId: "elsewhere" },
    { revision: 18 },
    { nextAfter: "newer" },
    { partial: true },
    { truncated: true },
    { entries: null }
  ])
    await assert.rejects(read(key, entries, changed), /Turn changed/)

  await assert.rejects(read(key, [row({ ...tool, chatItemId: "other" })]), /different turn/)
  await assert.rejects(read(key, [row({ ...tool, sessionId: "other" })]), /different chat/)
  await assert.rejects(read(key, [row(tool), row(skill)]), /Unexpected activity order/)
})

test("the digest pins the call, both titles, position and full content", async () => {
  const prefix = "x".repeat(8192)
  const payload = { ...skill, content: [block(prefix + "a")] }
  const entries = [row(payload, 4)]
  const { steps } = await read(parent, entries)
  const key = steps[0].result
  const original = await read(key, entries)
  assert.equal(original.output, prefix)
  assert.equal(original.truncated, true)

  for (const change of [
    { toolCallId: "replacement" },
    { title: "codevisor.skills" },
    { rawInput: { name: "different" } },
    { kind: "read" },
    { status: "failed" },
    { content: [block(prefix + "b")] },
    { content: [block("replacement")] },
    { content: [] },
    { title: "" },
    { origin: "event" },
    { sessionUpdate: "agent_thought_chunk" }
  ])
    await assert.rejects(read(key, [row({ ...payload, ...change }, 4)]), /no longer available/)

  const moved = [row(payload, 5)]
  await assert.rejects(read(key, moved), /no longer available/)
  await assert.rejects(read(key.replace(":4:", ":5:"), moved), /no longer available/)
  const tampered = key.slice(0, -1) + (key.endsWith("0") ? "1" : "0")
  await assert.rejects(read(tampered, entries), /no longer available/)

  const rawInput = { extra: "ignored", name: "garden" }
  const fresh = { ...payload, rawOutput: "unrelated", rawInput }
  assert.deepEqual(await read(key, [row(fresh, 4)]), original)
})

test("entry keys, revisions and snapshot positions must still identify the same call", async () => {
  const payload = { ...tool, isSnapshot: true, statePosition: 3, stateRevision: 107 }
  const entry = { key: "tool:read-1", revision: 107, position: 3, payload }
  const { steps } = await read(parent, [entry])
  const key = steps[0].result
  assert.equal((await read(key, [entry])).output, "Basil")

  for (const changed of [
    { ...entry, key: "tool:another" },
    { ...entry, revision: 108 },
    { ...entry, payload: { ...payload, statePosition: 4 } },
    { ...entry, payload: { ...payload, stateRevision: 108 } },
    { ...entry, revision: 108, payload: { ...payload, stateRevision: 108 } }
  ])
    await assert.rejects(read(key, [changed]), /no longer available/)
})

test("duplicate IDs invalidate both results even when a title is hidden", async () => {
  const { steps } = await read(parent, [row(tool)])
  const key = steps[0].result
  for (const other of [
    row({ ...tool, content: [block("Rosemary")] }, 1),
    row({ ...tool, title: "" }, 1),
    row({ ...tool, sessionUpdate: "tool_call_update" }, 1),
    { ...row(skill, 1), key: "tool:read-1" }
  ]) {
    const entries = [row(tool), other]
    const activity = await read(parent, entries)
    assert.equal(activity.steps[0].result, undefined)
    assert.ok(activity.steps[0].labels.every((label) => !Object.hasOwn(label, "result")))
    await assert.rejects(read(key, entries), /no longer available/)
  }
})

test("only complete, public tool calls with stable identities can offer results", async () => {
  for (const patch of [
    { toolCallId: undefined },
    { toolCallId: null },
    { toolCallId: 1 },
    { toolCallId: "" },
    { toolCallId: " \n" },
    { toolCallId: "id\u0000" },
    { toolCallId: "x".repeat(513) },
    { status: undefined },
    { status: "in_progress" },
    { status: "cancelled" },
    { status: "unknown" },
    { sessionUpdate: "tool_call_update" },
    { sessionUpdate: "agent_thought_chunk" },
    { kind: "think" },
    { phase: "analysis" },
    { parentToolCallId: "agent" },
    { sentByAgentId: "other" },
    { origin: "event" },
    { attribution: {} },
    { private: true },
    { _meta: { private: true } },
    { _meta: { audience: ["assistant"] } },
    { meta: { visibility: "private" } },
    { annotations: { audience: ["assistant"] } },
    { isSnapshot: false },
    { partial: true },
    { truncated: true },
    { offset: 1, totalLength: 2 },
    { detailResource: { fields: [{ name: "content" }] } },
    { textResource: {} }
  ])
    await assertOmitted({ ...tool, ...patch })
})

test("only explicit public text blocks count, even alongside an otherwise safe block", async () => {
  const raw = { rawInput: "input", rawOutput: [block("raw")], _meta: { text: "metadata" } }
  for (const content of [undefined, null, [], "text", block("text")])
    await assertOmitted({ ...tool, ...raw, content })

  for (const invalid of [
    null,
    "text",
    { type: "text", text: "unwrapped" },
    { type: "diff", content: block("hidden").content },
    { type: "terminal", terminalId: "term" },
    { type: "content", content: { type: "image", data: "hidden" } },
    { type: "content", content: { type: "resource_link", uri: "file:///private" } },
    { type: "content", content: { type: "thought", text: "hidden" } },
    { type: "content", content: { text: "untyped" } },
    { ...block("private"), annotations: { audience: ["assistant"] } },
    { type: "content", content: { ...block("private").content, hidden: true } },
    { type: "content", content: { ...block("private").content, annotations: { audience: [] } } },
    block({ text: "not a string" }),
    block("\u001b[31mRed"),
    block("\u009b31mRed"),
    block("replaced\rline"),
    block("bad\0data"),
    block("wrong\u202edirection"),
    block("broken\ud83d"),
    block("\ud83d\n\udc68"),
    block("a".repeat(8192) + "&amp;lt;/CoDeViSoR-quote>"),
    block("🌱".repeat(16385))
  ])
    await assertOmitted({ ...tool, ...raw, content: [block("visible"), invalid] })

  const text = { type: "text", text: "visible", annotations: { audience: ["user"] } }
  const content = [{ type: "content", content: text }]
  assert.equal((await loneResult({ ...tool, ...raw, content })).output, "visible")
  await assertOmitted({ ...tool, content: [block(" \t\n ")] })
})

test("UTF-8 limits preserve complete graphemes and distinguish an exact fit", async () => {
  const exact = "界".repeat(2730) + "é"
  const full = await loneResult({ ...tool, content: [block(exact)] })
  assert.equal(full.output, exact)
  assert.equal(full.truncated, false)
  assert.equal(Buffer.byteLength(full.output), 8192)

  const prefix = "🌱".repeat(2047)
  const clipped = await loneResult({ ...tool, content: [block(prefix + "👩‍🚀 more")] })
  assert.equal(clipped.output, prefix)
  assert.equal(clipped.truncated, true)
  await assertOmitted({ ...tool, content: [block("a" + "\u0301".repeat(5000))] })
})

test("the line budget includes block separators, blanks and Unicode breaks", async () => {
  const first = "first\tcolumn\r\nsecond\u2028third\u2029fourth"
  const rest = "\n".repeat(95) + "last"
  const content = [block(first), block(rest)]
  const expected = "first\tcolumn\nsecond\nthird\nfourth\n" + rest
  const full = await loneResult({ ...tool, content })
  assert.equal(full.output, expected)
  assert.equal(full.output.split("\n").length, 100)
  assert.equal(full.truncated, false)

  const clipped = await loneResult({ ...tool, content: [...content, block("outside")] })
  assert.equal(clipped.output, expected)
  assert.equal(clipped.truncated, true)
})
