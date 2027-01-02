import { existsSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { parseArgs } from "node:util"

const root = resolve(import.meta.dirname, "../../..")
const load = createRequire(join(root, "packages/mcp/package.json"))
const { Client, StreamableHTTPClientTransport } = load("@modelcontextprotocol/client")
const USAGE = `usage: node packages/blood/scripts/chat-tools.mjs [--beside] [--chat TITLE] CODE
       node packages/blood/scripts/chat-tools.mjs [--beside] [--chat TITLE] --file FILE

Runs CODE as the "execute" tool of a chat on \`./b server --fake-agent\`, or the one with --beside.
In it, use(name, args) calls a browser tool and js(code) runs code with \`browser\`:
  'await use("use_backend", { backend: "builtin" }); return use("tabs", { action: "new", url: "https://example.org" })'
  'return js("await (await browser.tabs.selected()).title()")'
Without a title it is the newest chat.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { beside: { type: "boolean" }, chat: { type: "string" }, file: { type: "string" } }
})
const code = values.file === undefined ? positionals[0] : readFileSync(values.file, "utf8")
if (code === undefined) {
  console.error(USAGE)
  process.exit(2)
}
const folder = join(root, "tmp/.codevisor", values.beside ? "fake-agent-beside" : "fake-agent")
const { port } = JSON.parse(readFileSync(join(folder, "data/server-port.json"), "utf8"))
const server = `http://127.0.0.1:${port}`

const chat = await chosenChat()
const kept = () => join(folder, "tools", `${chat.agentSessionId}.json`)
let answer = await call()
if (answer === undefined) {
  await takeATurnForAccess()
  answer = await call()
}
if (answer === undefined) throw new Error("The chat got no access to the tools")
for (const part of answer.content) console.log(part.type === "text" ? part.text : `[${part.type}]`)
process.exit(answer.isError ? 1 : 0)

async function chats() {
  return (await (await fetch(`${server}/v1/navigation`)).json()).sessions
}

async function chosenChat() {
  const sessions = await chats()
  const wanted = sessions.filter(({ title }) => values.chat === undefined || title === values.chat)
  if (wanted.length === 0) throw new Error(`There is no such chat, but: ${sessions.map(({ title }) => title).join(", ")}`)
  return wanted.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
}

async function takeATurnForAccess() {
  if (chat.agentSessionId) rmSync(kept(), { force: true })
  await fetch(`${server}/v1/sessions/${chat.id}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Hello" })
  })
  for (let n = 0; n < 100 && !(chat.agentSessionId && existsSync(kept())); n++) {
    await sleep(100)
    if (!chat.agentSessionId) chat.agentSessionId = (await chats()).find(({ id }) => id === chat.id)?.agentSessionId
  }
}

async function call() {
  if (!chat.agentSessionId || !existsSync(kept())) return undefined
  const access = JSON.parse(readFileSync(kept(), "utf8"))
  const client = new Client({ name: "trial", version: "1" })
  try {
    const headers = { Authorization: `Bearer ${access.token}` }
    await client.connect(new StreamableHTTPClientTransport(new URL(access.url), { requestInit: { headers } }))
  } catch (error) {
    if (error.data?.status === 401) return undefined
    throw error
  }
  const helpers = "const use = (name, args) => machines.current.tools[`browser.${name}`](args ?? {}); const js = (code) => use('js', { code });"
  const request = { name: "execute", arguments: { description: "Try the browser", code: `${helpers}\n${code}` } }
  return client.callTool(request, { timeout: 120_000 })
}
