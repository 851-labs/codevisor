import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"

const MADE_UP_CODEX = "../../../apps/server-conformance/runner/fake-codex.mjs"
const token = process.env.CODEVISOR_MCP_GATEWAY_TOKEN
const accessOfChats = join(dirname(process.env.FAKE_AGENT_LOG), "tools")
let url

const keepAccess = (line) => {
  const { method, params } = JSON.parse(line)
  url = params?.config?.mcp_servers?.codevisor?.url ?? url
  if (method !== "turn/start" || url === undefined) return
  mkdirSync(accessOfChats, { recursive: true })
  const access = join(accessOfChats, `${params.threadId}.json`)
  writeFileSync(access, JSON.stringify({ url, token }), { mode: 0o600 })
}

process.stdin.pause()
await import(MADE_UP_CODEX)
if (token) createInterface({ input: process.stdin }).on("line", keepAccess)
