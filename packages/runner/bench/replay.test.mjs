import assert from "node:assert/strict"
import test from "node:test"

import { claudeMessages } from "./agents.mjs"
import { gatewayFor } from "./gateway.mjs"
import { report } from "./report.mjs"

const text = (value) => ({ type: "text", text: value })
const prompt = text("replay:harness-bench-0001")
const reply = text("harness-bench session=0001 turn=0001")
const reminder = (value) => text("<system-reminder>\n" + value + "\n</system-reminder>")
const budget = reminder("<total_tokens>123 tokens left</total_tokens>")
const transcript = (content, role = "user") => {
  const data = { messages: [{ role, content }] }
  return JSON.parse(claudeMessages(JSON.stringify(data))).messages[0].content
}
const tool = (...content) => ({ type: "tool_result", tool_use_id: "id", content })

test("replay removes only known user-side metadata and keeps unrelated content", () => {
  const other = [prompt, text("unrelated"), reminder("extra text"), reply]
  assert.deepEqual(transcript([reminder("# Environment\nmacOS"), ...other, budget]), other)
  assert.deepEqual(transcript([budget, reply], "assistant"), [budget, reply])
  for (const block of [prompt, reply]) {
    assert.throws(() => transcript([reminder("# Environment\n" + block.text)]))
  }
})

test("the Claude receipt must be a single receipt line with an exact budget reminder", () => {
  const valid = "bench-receipt-0001-0002"
  const receipt = text(valid + "\n")
  assert.deepEqual(transcript([tool(receipt, budget)]), [tool(text(valid))])
  for (const extra of [
    tool(text("extra " + valid + "\n"), budget),
    tool(receipt, reminder("extra")),
    tool(receipt, budget, prompt)
  ]) {
    assert.deepEqual(transcript([extra]), [extra])
  }
})

test("the MCP gateway requires its token and a distinct receipt per turn", async (t) => {
  const server = await gatewayFor(1, 1)
  t.after(() => server.close())
  const { url, bearerToken } = server.gateways[0]
  const send = (token) =>
    fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "t",
        method: "tools/call",
        params: { name: "bench_echo", arguments: { session: 1, turn: 1 } }
      })
    })
  assert.equal((await send("invalid")).status, 401)
  assert.throws(() => server.count(), /missing tool/)
  const answer = await (await send(bearerToken)).json()
  assert.deepEqual(answer.result.content, [text("bench-receipt-0001-0001")])
  assert.equal(server.count(), 1)
  assert.equal((await send(bearerToken)).status, 400)
  assert.throws(() => server.count(), /duplicate tool/)
})

test("two chats on the same worker have distinct gateway URLs", async (t) => {
  const server = await gatewayFor(2, 1)
  t.after(() => server.close())
  const [first, second] = server.gateways
  assert.notEqual(first.url, second.url)
  assert.equal(first.bearerToken, second.bearerToken)
  const response = await fetch(first.url, {
    method: "POST",
    headers: { Authorization: "Bearer " + first.bearerToken, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "t",
      method: "tools/call",
      params: { name: "bench_echo", arguments: { session: 2, turn: 1 } }
    })
  })
  assert.equal(response.status, 400)
  assert.throws(() => server.count(), /wrong chat gateway/)
})

const trial = (harness, first) => ({
  agent: "gemini",
  model: "gemini",
  version: "v1",
  node: "v24",
  sessions: 1,
  pair: 1,
  harness,
  workload: "text",
  first,
  setup: 100,
  follow: [3, 5],
  turn: [4, 6],
  batchMs: 6,
  batchFirst: [4],
  workers: 1,
  rssMiB: 400,
  resume: 100,
  requests: 5,
  toolCalls: 0,
  titles: 0
})

test("compare complete matched rounds, keeping repeated observations together", () => {
  const control = trial("regular", 100)
  const kit = trial("kit", 75)
  const result = report([control, kit])
  assert.equal(result.prompts, 10)
  const metrics = result.results[0].variants.kit
  assert.deepEqual(metrics.first, {
    median: 75,
    p95: 75,
    pairedChangePct: -25,
    ci95Pct: [-25, -25]
  })
  assert.equal(metrics.follow.median, 4)
  assert.equal(metrics.follow.p95, 5)
  assert.throws(() => report([control]))
  assert.throws(() => report([control, kit, control, kit]))
  for (const bad of [
    { model: "other" },
    { requests: 6 },
    { pair: 2 },
    { follow: [1] },
    { first: 0 }
  ]) {
    assert.throws(() => report([control, { ...kit, ...bad }]))
  }
})

test("a tool round requires one extra request and one verified receipt per prompt", () => {
  const control = { ...trial("regular", 120), workload: "mcp", toolCalls: 5, requests: 10 }
  const kit = { ...control, harness: "kit" }
  const { prompts, tools } = report([control, kit])
  assert.equal(prompts, 10)
  assert.equal(tools, prompts)
  for (const invalid of [{ toolCalls: 4, requests: 9 }, { requests: 11 }, { workload: "text" }])
    assert.throws(() => report([control, { ...kit, ...invalid }]))
})

test("interrupting one chat checks the peer, the post-cancel state and both histories", () => {
  const row = {
    ...trial("regular", 100),
    sessions: 2,
    workload: "cancel",
    requests: 4,
    workers: 2,
    state: "reusable",
    peerFirst: 15,
    cancelMs: 9
  }
  const kit = { ...row, harness: "kit", cancelMs: 8 }
  const { results, prompts } = report([row, kit])
  assert.equal(prompts, 8)
  assert.equal(results[0].retired, 0)
  assert.equal(results[0].variants.kit.cancelMs.median, 8)
  for (const invalid of [{ requests: 5 }, { state: "retire" }, { peerFirst: null }])
    assert.throws(() => report([row, { ...kit, ...invalid }]))
})

test("server blocks verify one connection per chat without assigning paired confidence intervals", () => {
  const row = {
    ...trial("regular", 100),
    agent: "codex",
    layer: "server",
    sessions: 4,
    additional: [100, 110, 105],
    setup: [10, 20, 30, 40],
    requests: 12,
    workers: 4,
    follow: [5, 6, 7, 8],
    titles: 4,
    searches: 0
  }
  const kit = { ...row, harness: "kit" }
  const shared = { ...row, harness: "shared", workers: 1 }
  const { results } = report([row, kit, shared])
  assert.deepEqual(results[0].variants.shared.setup, { median: 25, p95: 40 })
  for (const invalid of [{ setup: 35 }, { workers: 2 }, { titles: 3 }, { searches: 1 }])
    assert.throws(() => report([row, kit, { ...shared, ...invalid }]))
})
