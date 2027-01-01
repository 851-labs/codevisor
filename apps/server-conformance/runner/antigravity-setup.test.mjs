import { mkdirSync } from "node:fs"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"

import { base, says, turn } from "./antigravity-scripts.mjs"
import { gateway, scenariosFor } from "./scenarios.mjs"

const { same, open, say, conversation, play } = scenariosFor("antigravity", base, "agy-1")
const Database = createRequire(new URL("../../../packages/db/package.json", import.meta.url))(
  "better-sqlite3"
)

const pick = (side, option, value) => side.ask(side.agents.setConfigOption("agy-1", option, value))

conversation("changes the model and the reasoning", {}, async (side) => [
  await pick(side, "thought_level", "medium"),
  await say(side, "same"),
  await pick(side, "thought_level", "high"),
  await say(side, "harder"),
  await pick(side, "model", "plain"),
  await pick(side, "thought_level", "high"),
  await pick(side, "model", "plain"),
  await say(side, "plainly"),
  await pick(side, "model", "flash"),
  await pick(side, "thought_level", "fast"),
  await pick(side, "model", "nobody"),
  await pick(side, "speed", "fast"),
  await side.ask(side.agents.setMode("agy-1", "plan")),
  await side.ask(side.agents.setGoal("agy-1", { objective: "Win" })),
  await side.ask(side.agents.clearGoal("agy-1")),
  await side.ask(side.agents.readSessionContext("agy-1")),
  await side.ask(side.agents.answerQuestion("agy-1", "q", { outcome: "cancelled" })),
  await side.ask(side.agents.replyToQuestion("agy-1", "q", { text: "Hi" })),
  await side.ask(side.agents.steer("agy-1", { text: "Left" }, "s1")),
  await side.ask(side.agents.stopTask("agy-1", "t"))
])

const limits = (side) => side.ask(side.agents.readHarnessUsageLimits("antigravity", side.folder))
const rows = [
  "Fetching usage...",
  "Gemini Models\tFive Hour Limit Remaining\t95%\t2026-10-19T01:00:00Z",
  "Gemini Models\tWeekly Limit Remaining\t60.5%\t2026-10-25T00:00:00Z",
  "Claude and GPT models\tweekly limit remaining\t-10%\tsoon",
  "Other\tMonthly Limit Remaining\t10%\tsoon",
  "\tWeekly Limit Remaining\t10%\tsoon",
  "Other\tWeekly Limit Remaining\t10\tsoon",
  "Other\tWeekly Limit Remaining\tnone%\tsoon",
  "Other\tWeekly Limit Remaining\t10%"
].join("\n")

for (const [name, usage] of Object.entries({
  listed: { text: rows },
  "not listed": { text: "Please visit the URL to log in" },
  refused: { text: rows, status: 1 }
}))
  same(`reads usage limits: ${name}`, { usage }, limits)

for (const [name, models] of Object.entries({
  "signed in": undefined,
  "signed out": { status: 1, stderr: "Fetching models\nPlease log in first\n" },
  "signed out, plainly": { status: 1, text: "Not logged in" },
  broken: { status: 1, stderr: "Fetching models\n\nThe disk is full\n" },
  "quietly broken": { status: 4 }
}))
  same(`finds Antigravity ${name}`, { models }, (side) =>
    side.ask(side.agents.probeHarnessAuth("antigravity"))
  )

same("doesn't sign in or out", {}, async (side) => [
  await side.ask(side.agents.authenticateHarness("antigravity", "any")),
  await side.ask(side.agents.logoutHarness("antigravity"))
])

const conversations = [
  ["c-1", " Fix the build ", "", '["file:///Users/me/repo","file:///other"]', 1_760_000_000, "", 0],
  ["c-2", "", "Explain this", "file:///Users/me/a%20b,file:///c", 1_760_000_000_000, null, null],
  ["c-3", null, null, '"/Users/me/plain"', "2026-10-13T12:00:00Z", null, 0],
  ["c-4", " ", " ", "file://localhost/Users/me/repo", "1760000000", null, 0],
  ["drive", "Local", "", "file:///D:/Work/a%20b", 1_770_000_001, "", 0],
  ["c-5", "Nested", "", "file:///r", 1, "p", 0],
  ["c-6", "Deep", "", "file:///r", 1, null, 1],
  [null, "Nameless", "", "file:///r", 1, null, 0],
  ["c-8", "Homeless", "", null, 1, null, 0],
  ["c-9", "Lost", "", '["", "file://remote-host/x", "relative/dir", 7]', 1, null, 0],
  ["c-10", "Someday", "", "file:///r", "yesterday", null, 0],
  ["c-11", "Never", "", "file:///r", null, null, 0],
  ["c-12", "Odd", "", '{"a":1}', 5, null, 0]
]
const keepConversations = (side, root) => {
  const folder = join(side.base, root, "antigravity-cli")
  mkdirSync(folder, { recursive: true })
  const database = new Database(join(folder, "conversation_summaries.db"))
  database.exec(
    "CREATE TABLE conversation_summaries (conversation_id, title, preview, workspace_uris, last_modified_time, parent_conversation_id, nesting_depth)"
  )
  const insert = database.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)")
  for (const row of conversations) insert.run(...row)
  database.close()
}
const list = (side, account, options) =>
  side.ask(side.agents.listAgentSessions("antigravity", account, options))

same("lists saved chats", {}, async (side) => {
  keepConversations(side, "home/.gemini")
  return [await list(side), await list(side, undefined, { limit: 2 })]
})
same("lists another account's saved chats", {}, async (side) => {
  keepConversations(side, "account")
  const env = { CODEVISOR_AGY_GEMINI_DIR: `${side.base}/account` }
  return [await list(side), await list(side, { id: "work", profileKind: "managed", env })]
})
same(
  "finds no saved chats in a broken list",
  { files: { "home/.gemini/antigravity-cli/conversation_summaries.db": "odd" } },
  (side) => list(side)
)

same("inspects Antigravity", {}, async (side) => [
  await side.ask(side.agents.inspectHarness("antigravity", side.folder)),
  await side.ask(
    side.agents.inspectHarness("antigravity", side.folder, undefined, { model: "flash" })
  ),
  await open(side)
])

const answerWith = (response, status, headers, body) => {
  response.writeHead(status, headers)
  response.end(body)
}
const answers = {
  initialize: (response, id) =>
    answerWith(
      response,
      200,
      { "content-type": "application/json", "mcp-session-id": "s-1" },
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: { protocolVersion: "2025-11-25", serverInfo: { name: "x" } }
      })
    ),
  "notifications/initialized": (response) => answerWith(response, 202, {}, ""),
  "tools/list": (response, id) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.write(': hello\n\nevent: message\r\ndata: {"jsonrpc":"2.0",\r\n')
    setTimeout(() => {
      response.write(`data: "id":${id},"result":{"tools":[]}}\r\n\r\ndata: broken\n\n`)
      response.end(`data:{"jsonrpc":"2.0","method":"note"}\n\n`)
    }, 20)
  },
  batch: (response, id) =>
    answerWith(
      response,
      200,
      { "content-type": "application/json; charset=utf-8" },
      JSON.stringify([
        { jsonrpc: "2.0", id, result: 1 },
        { jsonrpc: "2.0", method: "more" }
      ])
    ),
  refused: (response) => answerWith(response, 401, { "content-type": "application/json" }, "{}")
}

const serveTools = async (seen) => {
  const listening = new Set()
  const server = createServer((request, response) => {
    const { authorization, accept } = request.headers
    const known = {
      method: request.method,
      authorization,
      accept,
      session: request.headers["mcp-session-id"],
      protocol: request.headers["mcp-protocol-version"]
    }
    if (request.method === "GET") {
      seen.push(known)
      listening.add(response)
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.write('data: {"jsonrpc":"2.0","method":"listening"}\n\n')
      return
    }
    let body = ""
    request.on("data", (part) => (body += part))
    request.on("end", () => {
      const message = JSON.parse(body)
      seen.push({ ...known, message })
      answers[message.method](response, message.id)
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    close: () => {
      for (const response of listening) response.end()
      server.closeAllConnections()
      server.close()
    }
  }
}

const ask = (id, method, params, count = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
  answers: count
})
const toolUse = [
  ask(1, "initialize", { protocolVersion: "2025-11-25" }),
  { jsonrpc: "2.0", method: "notifications/initialized", answers: 1 },
  ask(2, "tools/list", undefined, 2),
  ask(3, "batch", undefined, 2),
  ask(4, "refused")
]

conversation(
  "lets Antigravity use Codevisor's tools",
  { turns: { "": turn({ tools: toolUse }, says("Used")) } },
  async (side) => {
    const seen = []
    const tools = await serveTools(seen)
    try {
      const opened = await side.ask(
        side.agents.createAgentSession("antigravity", side.folder, side.sink, undefined, {
          ...gateway,
          url: tools.url
        })
      )
      return [opened, await say(side, "use"), seen]
    } finally {
      tools.close()
    }
  }
)

void play("Setting Antigravity up")
