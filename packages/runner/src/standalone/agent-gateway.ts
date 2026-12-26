import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdir } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"

import type { HarnessAccountContext, ToolGatewayConfig } from "@codevisor/agent-runtime"
import {
  claudeGatewayRoute,
  HttpFailure,
  isDirectLocalRequest,
  stringField,
  makeClaudeGateway
} from "@codevisor/machine-routes"
import { Schema } from "effect"

import { ensureAgentCheckout } from "./agent-checkout.js"
import type { sessionRequest } from "./session-routes.js"

const decode = Schema.decodeUnknownSync(
  Schema.Struct({
    accountId: Schema.NonEmptyString,
    cwd: Schema.NonEmptyString,
    authMethod: Schema.optionalKey(Schema.Literal("apiKey")),
    accessToken: Schema.NonEmptyString
  })
)

const secret = () => randomBytes(32).toString("base64url")

interface Options {
  readonly request: ReturnType<typeof sessionRequest>
  readonly root: string
  readonly dataDir: string
  readonly install: () => Promise<void>
  readonly changed?: () => void
}

export const agentGateway = async ({ request, root, dataDir, install, changed }: Options) => {
  const callers = new Map<string, string>()
  const token = async (chatId: string, rejected?: string) =>
    decode(await request(chatId, "claude-token", "", { rejected }))
  const claude = makeClaudeGateway({
    token,
    isSignedOut: (error) => error instanceof HttpFailure && [401, 403, 409].includes(error.status)
  })
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (!isDirectLocalRequest(req) || req.headers.origin !== undefined)
      return res.writeHead(403).end()
    const url = new URL(req.url ?? "/", baseUrl)
    if (url.pathname.startsWith(claudeGatewayRoute + "/")) return claude.handle(req, res, url)
    if (url.pathname !== "/mcp") return res.writeHead(404).end()
    const chatId = callers.get(req.headers.authorization ?? "")
    if (!chatId) return res.writeHead(401).end()
    if (req.method !== "POST") return res.writeHead(405).end()
    const { serveAgentTools } = await import("./agent-tools.js")
    return serveAgentTools(req, res, async (body) => {
      const result = await request(chatId, "agents", "", body)
      const action = stringField(body, "action")
      if (action === "start" || action === "message") changed?.()
      return result
    })
  }
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  server.listen(0, "127.0.0.1")
  server.unref()
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing agent gateway address")
  const baseUrl = "http://127.0.0.1:" + address.port
  const forget = (chatId: string) => {
    for (const [key, id] of callers) if (id === chatId) callers.delete(key)
    claude.forget(chatId)
  }
  const tools = (chatId: string): ToolGatewayConfig => {
    forget(chatId)
    const bearerToken = secret()
    callers.set("Bearer " + bearerToken, chatId)
    return { name: "codevisor", url: baseUrl + "/mcp", bearerToken }
  }
  const account = async (chatId: string, cwd: string): Promise<HarnessAccountContext> => {
    const current = await token(chatId)
    if (current.cwd !== cwd || !/^shared-[a-zA-Z0-9-]+$/.test(current.accountId))
      throw new HttpFailure(403, "That Claude agent isn't assigned to this checkout.")
    await install()
    await ensureAgentCheckout(root, chatId, cwd)
    const path = join(dataDir, "claude", current.accountId)
    await mkdir(path, { recursive: true, mode: 0o700 })
    const bearer = secret()
    forget(chatId)
    claude.register(chatId, bearer)
    return {
      id: current.accountId,
      profileKind: "managed",
      env: {
        CLAUDE_CONFIG_DIR: path,
        ...(current.authMethod === "apiKey"
          ? { ANTHROPIC_API_KEY: bearer }
          : { CLAUDE_CODE_OAUTH_TOKEN: bearer }),
        ANTHROPIC_BASE_URL: baseUrl + claudeGatewayRoute,
        _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "true"
      }
    }
  }
  return {
    tools,
    account,
    forget,
    close: async () => {
      callers.clear()
      claude.close()
      server.close()
      server.closeAllConnections()
      await once(server, "close")
    }
  }
}
