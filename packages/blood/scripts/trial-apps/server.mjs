import { readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const MIME_TYPE = "text/html;profile=mcp-app"
const pages = new Map(
  [join(here, "board.html"), ...process.argv.slice(2)].map((file) => [basename(file, ".html"), file])
)
const rows = Array.from({ length: 12 }, (_, i) => `Row ${i + 1}`)

const uriOf = (page) => `ui://trial/${page}`
const text = { type: "object", properties: { text: { type: "string" } }, required: ["text"] }
const nothing = { type: "object", properties: {} }
const tools = [
  ...[...pages.keys()].map((page) => ({
    name: `show_${page}`,
    description: `Shows the trial page "${page}" in the chat.`,
    inputSchema: nothing,
    _meta: { ui: { resourceUri: uriOf(page) } }
  })),
  { name: "add_row", description: "Adds a row to the trial board.", inputSchema: text },
  { name: "list_rows", description: "Lists the rows of the trial board.", inputSchema: nothing }
]

const listed = () => ({
  content: [{ type: "text", text: rows.join("\n") }],
  structuredContent: { rows }
})
const call = ({ name, arguments: given }) => {
  if (name === "add_row") rows.push(String(given?.text ?? ""))
  return listed()
}
const answers = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion,
    capabilities: { tools: {}, resources: {} },
    serverInfo: { name: "Trial board", version: "1.0.0" }
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools }),
  "tools/call": call,
  "resources/list": () => ({
    resources: [...pages.keys()].map((page) => ({ uri: uriOf(page), name: page, mimeType: MIME_TYPE }))
  }),
  "resources/read": ({ uri }) => {
    const file = [...pages].find(([page]) => uriOf(page) === uri)?.[1]
    if (file === undefined) throw new Error(`There is no ${uri}`)
    return { contents: [{ uri, mimeType: MIME_TYPE, text: readFileSync(file, "utf8") }] }
  }
}

const respond = ({ id, method, params }) => {
  const answer = answers[method]
  if (answer === undefined) return { id, error: { code: -32601, message: `No ${method} here` } }
  try {
    return { id, result: answer(params ?? {}) }
  } catch (error) {
    return { id, error: { code: -32602, message: error.message } }
  }
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const asked = JSON.parse(line)
  if (asked.id === undefined) return
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...respond(asked) })}\n`)
})
