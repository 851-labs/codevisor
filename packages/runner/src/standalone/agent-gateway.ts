import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdir } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { join } from "node:path"

import type { HarnessAccountContext, ToolGatewayConfig } from "@codevisor/agent-runtime"
import { SessionSummary } from "@codevisor/api"
import {
  claudeGatewayRoute,
  HttpFailure,
  isDirectLocalRequest,
  makeClaudeGateway
} from "@codevisor/machine-routes"
import { Schema } from "effect"

import { ensureAgentCheckout } from "./agent-checkout.js"
import type { ChatBinding } from "./chat-bindings.js"
import { codexAccount } from "./managed-project.js"
import { runnerTools, type ToolHost } from "./runner-tools.js"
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
  readonly machine?: ToolHost["machine"]
  readonly cloud?: ToolHost["cloud"]
  readonly project?: ToolHost["project"]
  readonly local?: ToolHost["local"]
  readonly onEvent?: ToolHost["onEvent"]
  readonly plugins?: ToolHost["plugins"]
  readonly savedSkills?: ToolHost["savedSkills"]
  readonly request: ReturnType<typeof sessionRequest>
  readonly root: string
  readonly dataDir: string
  readonly install: () => Promise<void>
}

export const agentGateway = async ({
  request,
  root,
  dataDir,
  install,
  machine,
  cloud,
  local,
  project,
  savedSkills,
  plugins,
  onEvent
}: Options) => {
  const gateway = runnerTools(
    {
      machine: machine ?? { id: "local", name: "Sandbox" },
      cloud: cloud ?? {
        machines: () => [],
        request: async () => {
          throw new Error("No paired machine")
        }
      },
      project,
      savedSkills,
      plugins,
      onEvent,
      ...(local && { local })
    },
    dataDir
  )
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
    const children: import("./agent-tools.js").AgentOperations = {
      call: (body) => request(chatId, "agents", "", body),
      archive: (id) => request(id.toUpperCase(), "archive", "", { callerAgentId: chatId })
    }
    return serveAgentTools(req, res, children, await gateway.forChat(chatId, children))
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
  const revokeTools = (chatId: string) => {
    gateway.forget(chatId)
    for (const [key, id] of callers) if (id === chatId) callers.delete(key)
  }
  const forget = (chatId: string) => {
    revokeTools(chatId)
    claude.forget(chatId)
  }
  const tools = (chatId: string): ToolGatewayConfig => {
    revokeTools(chatId)
    const bearerToken = secret()
    callers.set("Bearer " + bearerToken, chatId)
    return { name: "codevisor", url: baseUrl + "/mcp", bearerToken }
  }
  const prepareClaude = async (
    current: ReturnType<typeof decode>,
    cwd: string,
    ownerId: string
  ) => {
    if (current.cwd !== cwd || !/^shared-[a-zA-Z0-9-]+$/.test(current.accountId))
      throw new HttpFailure(403, "That Claude agent isn't assigned to this checkout.")
    await install()
    await ensureAgentCheckout(root, ownerId, cwd)
    const path = join(dataDir, "claude", current.accountId)
    await mkdir(path, { recursive: true, mode: 0o700 })
    const bearer = secret()
    const context: HarnessAccountContext = {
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
    return { bearer, context }
  }
  const account = async (
    chatId: string,
    cwd: string,
    assigned?: ReturnType<typeof decode>,
    ownerId = chatId
  ) => {
    const { bearer, context } = await prepareClaude(assigned ?? (await token(chatId)), cwd, ownerId)
    forget(chatId)
    claude.register(chatId, bearer)
    return context
  }
  const inspectClaude = async <T>(
    cwd: string,
    sessionId: string | null,
    inspect: (account: HarnessAccountContext) => Promise<T>
  ) => {
    if (!project) return undefined
    const sessions = decodeSessions(await request(project.id, "navigation", ""))
    const candidates = sessions.filter(
      (s) =>
        s.harnessId === "claude-code" &&
        s.cwd === cwd &&
        !s.isArchived &&
        s.createdByAgentId &&
        (sessionId === null || s.id.toLowerCase() === sessionId.toLowerCase())
    )
    const chat = candidates[0]
    if (
      !chat?.harnessAccountId ||
      candidates.some((s) => s.harnessAccountId !== chat.harnessAccountId)
    )
      return undefined

    const current = decodeAssignment(await request(chat.id, "agent-access", "", {}))
    if (
      current.kind !== "agent" ||
      current.harnessId !== "claude-code" ||
      current.accountId !== chat.harnessAccountId
    )
      throw new HttpFailure(403, "This chat assignment changed")
    const { bearer, context } = await prepareClaude(
      decode(current),
      cwd,
      current.worktreeOwnerId ?? chat.id
    )
    claude.register(chat.id, bearer)
    try {
      return await inspect(context)
    } finally {
      claude.revoke(bearer)
    }
  }
  const assignedAccount = async (
    binding: ChatBinding,
    chatId: string,
    rootAccount: () => Promise<HarnessAccountContext>
  ) => {
    const access = async (rejected?: string) => {
      const raw = await request(chatId, "agent-access", "", { rejected })
      const assignment = decodeAssignment(raw)
      if (
        assignment.cwd !== binding.cwd ||
        assignment.harnessId !== binding.harnessId ||
        (binding.assignmentId && binding.assignmentId !== assignment.assignmentId)
      )
        throw new HttpFailure(403, "This chat assignment changed")
      return assignment
    }
    const current = await access()
    if (current.kind === "root") return rootAccount()
    const owner = current.worktreeOwnerId ?? chatId
    if (current.harnessId === "claude-code")
      return account(chatId, binding.cwd, decode(current), owner)
    await ensureAgentCheckout(root, owner, binding.cwd)
    const { accountId } = current
    if (!/^shared-[a-zA-Z0-9-]+$/.test(accountId))
      throw new HttpFailure(403, "Invalid subagent account")
    let first = true
    return codexAccount(join(dataDir, "codex-agents", accountId), accountId, async (rejected) => {
      let credential: Awaited<ReturnType<typeof access>> = current
      if (!first) credential = await access(rejected)
      first = false
      if (
        credential.kind !== "agent" ||
        credential.harnessId !== "codex" ||
        credential.accountId !== accountId
      )
        throw new HttpFailure(403, "Agent account changed")
      return { ...credential, harnessId: "codex" as const }
    })
  }
  return {
    assignedAccount,
    inspectClaude,
    tools,
    account,
    forget,
    close: async () => {
      for (const id of callers.values()) gateway.forget(id)
      callers.clear()
      claude.close()
      server.close()
      server.closeAllConnections()
      await once(server, "close")
    }
  }
}

const decodeSessions = Schema.decodeUnknownSync(Schema.Array(SessionSummary))

const assignment = {
  cwd: Schema.NonEmptyString,
  assignmentId: Schema.NonEmptyString,
  harnessId: Schema.Literals(["codex", "claude-code"])
}
const decodeAssignment = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({ ...assignment, kind: Schema.Literal("root") }),
    Schema.Struct({
      ...assignment,
      kind: Schema.Literal("agent"),
      worktreeOwnerId: Schema.optionalKey(Schema.String),
      accountId: Schema.NonEmptyString,
      accessToken: Schema.NonEmptyString,
      organizationId: Schema.optionalKey(Schema.NonEmptyString),
      planType: Schema.optionalKey(Schema.NonEmptyString),
      authMethod: Schema.optionalKey(Schema.String)
    })
  ])
)
