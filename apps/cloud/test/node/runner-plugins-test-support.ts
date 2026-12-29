import { CredentialCommand, SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import { chatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import { user } from "@codevisor/cloud-db/schema"
import { accountPath, RealtimeClient } from "@codevisor/cloud-realtime"
import {
  openSharedCredential,
  sealSharedCredential,
  type SharedTokenBundle
} from "@codevisor/harness-manager/sign-ins"
import { mcpTokenBundle } from "@codevisor/mcp/oauth-grant"
import { Schema } from "effect"
import { onTestFinished, vi } from "vitest"
import { z } from "zod"

import { insertSession } from "../../src/chats/machine-session.ts"
import type { CloudEnv } from "../../src/env.ts"
import { cloudRealtimeSigner } from "../../src/realtime.ts"
import type { StoredSandbox } from "../../src/sandboxes/records.ts"
import { runnerPlugins } from "../../src/sandboxes/runner-plugins.ts"
import type { CredentialReference } from "../../src/sandboxes/tokens.ts"
import { fakeSandboxWorld } from "./sandbox-test-support.ts"

const reference = { id: "fal-credential-0001", key: Buffer.alloc(32, 3).toString("base64url") }
const endpoint = "https://mcp.fal.example/mcp"
export const tokenServer = "https://signin.fal.example"
const deviceId = "assigned-runner"
const workspaceId = "workspace"
const projectId = "runner-project"
const sandbox: StoredSandbox = {
  id: "sandbox",
  name: "Sandbox",
  projectId: "source",
  workspaceId,
  deviceId,
  provider: "daytona",
  platform: "linux",
  createdOn: "codevisor-cloud",
  state: "ready",
  createdAt: "2026-12-01T00:00:00Z",
  runner: { projectId, accountId: "codex", archiveBase: "base" }
}

export const fal = {
  name: "Fal",
  enabled: true,
  transport: "http",
  url: endpoint,
  authType: "oauth",
  oauthCredential: reference,
  headers: { "X-Team": "private-header" }
}

export const setupPlugins = async (grant: Partial<SharedTokenBundle> = {}) => {
  const { db, deps } = await fakeSandboxWorld()
  const { userId, services, environment } = deps
  const chatKey = new Uint8Array(32).fill(5)
  const access = {
    userId,
    deviceId,
    chatId: crypto.randomUUID(),
    cipher: await chatCipher(chatKey)
  }
  await deps.records.put(sandbox)
  await services.store.workspaces.attach(
    userId,
    sandbox,
    Buffer.from(chatKey).toString("base64url")
  )
  await insertSession(
    db,
    access,
    {
      id: access.chatId,
      projectId,
      workspaceId,
      serverId: deviceId,
      harnessId: "codex",
      origin: "codevisor",
      title: "Test",
      createdAt: sandbox.createdAt
    },
    "/project",
    workspaceId
  )

  const vault = credentialHub(userId, services.runtime.clock.now(), grant)
  const bindings = {
    PUBLIC_BASE_URL: "https://cloud.example",
    INSTANCE_NAME: "test",
    DEV_AUTH: "1"
  }
  const env: CloudEnv = {
    ...bindings,
    DB: db,
    SANDBOX_SECRETS_KEY: "1:" + Buffer.alloc(32, 7).toString("base64url"),
    sandboxRuntime: {
      ...services.runtime,
      signIns: {
        open: openSharedCredential,
        seal: sealSharedCredential,
        refresh: async () => {
          throw new Error("Expected an MCP refresh")
        }
      }
    },
    realtime: vault.client,
    realtimeSigner: cloudRealtimeSigner(bindings),
    rateLimitStorage: undefined
  }
  const send = (input: unknown, caller = access) => runnerPlugins(env, caller, input)
  const describe = async (plugin: string) =>
    z
      .object({ id: z.uuid() })
      .passthrough()
      .parse(await send({ action: "describe", plugin }))

  let wallMs = 0
  const write = (key: string, value: unknown, namespace = "mcps", deleted = false) =>
    environment.merge(namespace, [
      {
        key,
        value,
        deleted,
        timestamp: { wallMs: ++wallMs, counter: 0, deviceId: "desktop" }
      }
    ])
  const place = (changes: Partial<StoredSandbox>) => deps.records.put({ ...sandbox, ...changes })
  const consent = () => services.store.agree(userId, SANDBOX_STATEMENT_VERSION)
  const otherAccess = async () => {
    const id = crypto.randomUUID()
    await db.insert(user).values({ id, name: "Other", email: id + "@example.test" })
    await services.store.agree(id, SANDBOX_STATEMENT_VERSION)
    return { ...access, userId: id }
  }
  const upstream = remoteMcp()
  return {
    send,
    describe,
    write,
    place,
    consent,
    access,
    otherAccess,
    vault,
    upstream,
    env,
    environment
  }
}

const credentialHub = (userId: string, now: number, overrides: Partial<SharedTokenBundle>) => {
  const bundle = mcpTokenBundle(
    endpoint,
    {
      authorizationServerUrl: tokenServer,
      resource: new URL("https://mcp.fal.example/"),
      client: { client_id: "fal-client" }
    },
    {
      access_token: "initial-access",
      refresh_token: "private-refresh",
      token_type: "Bearer",
      expires_in: 3600
    },
    now
  )
  const credentials = new Map<string, string>()
  const path = (ref: CredentialReference) => accountPath(userId, "/credentials/" + ref.id)
  const seed = (
    grant: SharedTokenBundle,
    ref = {
      id: "plugin-credential-" + credentials.size,
      key: Buffer.alloc(32, credentials.size).toString("base64url")
    }
  ) => {
    credentials.set(path(ref), sealSharedCredential(ref, grant))
    return ref
  }
  seed({ ...bundle, ...overrides }, reference)
  const actions: string[] = []
  const client = new RealtimeClient({
    baseUrl: "https://realtime.example",
    token: async () => "internal",
    transport: async (request) => {
      const target = new URL(request.url).pathname
      if (!credentials.has(target)) return new Response(null, { status: 403 })
      const command = Schema.decodeUnknownSync(CredentialCommand)(await request.json())
      actions.push(command.action)
      if (command.action === "acquire" || command.action === "start")
        return Response.json({ status: "acquired" })
      if (command.action === "commit") credentials.set(target, command.sealed)
      return Response.json({
        status: "ready",
        credential: { generation: 1, sealed: credentials.get(target), revoked: false }
      })
    }
  })
  const read = (ref = reference) => openSharedCredential(ref, credentials.get(path(ref))!)
  return { client, actions, seed, read }
}

const rpc = z.object({
  method: z.string(),
  id: z.unknown().optional(),
  params: z.unknown().optional()
})
const tools = [
  {
    name: "models.search",
    description: "Find a model",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
    _meta: { private: "internal metadata" }
  },
  { name: "appOnly", inputSchema: { type: "object" }, _meta: { ui: { visibility: ["app"] } } }
]

const remoteMcp = () => {
  const calls: Array<{ auth: string | null; team: string | null; params: unknown }> = []
  const requests: Array<{ method: string; params: unknown }> = []
  const refresh: URLSearchParams[] = []
  const settings = { text: "model returned", reject: false }
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    if (request.redirect !== "error") return new Response(null, { status: 403 })
    if (request.url === tokenServer + "/token") {
      refresh.push(new URLSearchParams(await request.text()))
      return Response.json({
        access_token: "renewed-access",
        refresh_token: "rotated-refresh",
        expires_in: 3600,
        token_type: "Bearer"
      })
    }
    if (request.method !== "POST") return new Response(null, { status: 405 })
    const { method, id, params } = rpc.parse(await request.json())
    requests.push({ method, params })
    const base = { jsonrpc: "2.0", id }
    const result = (value: unknown) => Response.json({ ...base, result: value })
    if (method === "initialize")
      return result({
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "remote", version: "1", description: "Remote model service" }
      })
    if (method.startsWith("notifications/")) return new Response(null, { status: 202 })
    if (method === "tools/list") return result({ tools })
    if (method === "events/list") return result({ events: [{ name: "model.updated" }] })
    if (method === "tools/call") {
      const auth = request.headers.get("authorization")
      calls.push({ auth, team: request.headers.get("x-team"), params })
      if (auth === "Bearer initial-access") return new Response("expired", { status: 401 })
      if (settings.reject) return new Response(settings.text, { status: 500 })
      return result({
        content: [{ type: "text", text: settings.text }],
        _meta: { private: "hidden" }
      })
    }
    return Response.json({ ...base, error: { code: -32601, message: "Method not found" } })
  })
  vi.stubGlobal("fetch", fetchImpl)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  return { calls, requests, refresh, settings, fetchImpl }
}
