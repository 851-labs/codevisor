import { createRequire } from "node:module"

const load = createRequire(new URL("../../../../packages/mcp/package.json", import.meta.url))
const { McpServer } = load("@modelcontextprotocol/server")
const { StdioServerTransport } = load("@modelcontextprotocol/server/stdio")
const { z } = load("zod")

const server = new McpServer({ name: "stand-in-tools", version: "1" })
const said = (text) => ({ content: [{ type: "text", text }] })

server.registerTool(
  "greet",
  { description: "Greets somebody", inputSchema: z.object({ name: z.string() }) },
  async ({ name }) => said(`${process.env.GREETING ?? "Hello"}, ${name}!`)
)
server.registerTool("where", { description: "Says where it runs" }, async () => said(process.cwd()))
server.registerTool("leave", { description: "Stops this server" }, async () => {
  process.stderr.write("the tools went home\n")
  setTimeout(() => process.exit(3), 20)
  return said("bye")
})

await server.connect(new StdioServerTransport())
