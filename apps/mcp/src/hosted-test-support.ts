import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { CloudMachinePresence } from "@codevisor/api"
import { makeCodeExecutor } from "@codevisor/automation/code-execution"
import { AppConnectionError, GatewayChannelError } from "@codevisor/cloud-client"
import type { McpAccessToken } from "@codevisor/cloud-realtime"
import {
  makeExecutionJobs,
  makeFleet,
  systemExecutionTimers,
  type ExecutionJobs
} from "@codevisor/mcp/gateway-core"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"

import type { AccessVerifier } from "./access.js"
import type { Affinity } from "./affinity.js"
import type { Grant, GrantRuntime, Grants } from "./grants.js"
import { makeHostedMcp } from "./hosted-mcp.js"
import { hostedSkillEntries } from "./skills.js"

export const PUBLIC_BASE_URL = "https://cloud.example"

export const presence = (overrides: Partial<CloudMachinePresence> = {}): CloudMachinePresence => ({
  deviceId: "device-studio",
  serverId: "m-studio",
  name: "Studio",
  publicKey: "key",
  online: true,
  lastSeenAt: "2100-01-01T00:00:00.000Z",
  connectedAgents: true,
  ...overrides
})

export interface MachineCall {
  readonly deviceId: string
  readonly path: string
  readonly args: unknown
  readonly origin: unknown
}

export interface CloudCall {
  readonly method: string
  readonly path: string
  readonly body: unknown
  readonly authorization: string | undefined
}

export class FakeAccount {
  cloudUrl = ""
  cloudCalls: Array<CloudCall> = []
  cloudSkills: Array<{ name: string; hash: string; archive: Uint8Array }> | undefined
  cloudAnswer: (call: CloudCall) => { status: number; body?: unknown } = () => ({
    status: 409,
    body: { error: "Turn on sandboxes first" }
  })
  machines: Array<CloudMachinePresence> = [presence()]
  calls: Array<MachineCall> = []
  revoked = new Set<string>()
  unreachable = false
  skills: Array<{
    name: string
    summary: string
    builtin: boolean
    text: string
    files?: Record<string, string>
  }> = []
  skillCalls: Array<{ deviceId: string; path: string; args: unknown }> = []
  answer: (call: MachineCall) => Promise<unknown> = async (call) => ({ ran: call.path })

  skillAnswer(path: string, args: unknown): unknown {
    if (path === "describe.skills") {
      return {
        skills: this.skills.map(({ name, summary, builtin }) => ({ name, summary, builtin }))
      }
    }
    const skill = this.skills.find((entry) => entry.name === skillArg(args, "name"))
    const file = skillArg(args, "file")
    if (skill === undefined) return { isError: true, text: "No skill named that" }
    if (file === undefined) return { isError: false, text: skill.text }
    const content = skill.files?.[file]
    return content === undefined
      ? { isError: true, text: `${skill.name} has no ${file}` }
      : { isError: false, text: content }
  }

  runtime(grant: Grant): GrantRuntime {
    return {
      grant,
      ready: async () => {
        if (this.revoked.has(grant.id)) {
          throw new AppConnectionError("revoked", "access was revoked")
        }
        if (this.unreachable) throw new AppConnectionError("unreachable", "the cloud relay closed")
      },
      revoked: () => this.revoked.has(grant.id),
      cloud: () => ({ url: this.cloudUrl, token: `cloud-token-${grant.id}` }),
      fleet: makeFleet({
        cloud: {
          machines: () => this.machines,
          request: async (deviceId, body) => {
            const target = this.machines.find((machine) => machine.deviceId === deviceId)
            if (target?.online !== true) {
              throw new GatewayChannelError("before-send", "machine-offline")
            }
            const parsed: unknown = JSON.parse(body)
            if (!isRecord(parsed) || typeof parsed["path"] !== "string") throw new Error("bad call")
            if (parsed["path"] === "describe.skills" || parsed["path"] === "describe.skill") {
              this.skillCalls.push({ deviceId, path: parsed["path"], args: parsed["args"] })
              return {
                status: 200,
                body: JSON.stringify({ result: this.skillAnswer(parsed["path"], parsed["args"]) })
              }
            }
            const call = {
              deviceId,
              path: parsed["path"],
              args: parsed["args"],
              origin: parsed["origin"]
            }
            this.calls.push(call)
            return { status: 200, body: JSON.stringify({ result: await this.answer(call) }) }
          }
        },
        now: () => Date.parse("2100-01-01T00:05:00.000Z"),
        isSelf: () => false
      })
    }
  }
}

const skillArg = (args: unknown, key: string): string | undefined =>
  isRecord(args) && typeof args[key] === "string" ? args[key] : undefined

export const GRANTS: Record<string, Grant & McpAccessToken> = {
  "token-claude": {
    id: "grant-claude",
    deviceId: "connected-agent:grant-claude",
    clientName: "Claude",
    userId: "user-1",
    clientId: "client-claude",
    expiresAtMs: Number.MAX_SAFE_INTEGER
  },
  "token-other": {
    id: "grant-other",
    deviceId: "connected-agent:grant-other",
    clientName: "Other app",
    userId: "user-1",
    clientId: "client-other",
    expiresAtMs: Number.MAX_SAFE_INTEGER
  }
}

const access: AccessVerifier = {
  verify: async (authorization) => GRANTS[authorization?.replace(/^Bearer /, "") ?? ""]
}

export interface Hosted {
  readonly url: string
  readonly account: FakeAccount
  readonly jobs: ExecutionJobs
  readonly connect: (token: string) => Promise<Client>
  readonly close: () => Promise<void>
}

const serveCloud = (account: FakeAccount, request: IncomingMessage, response: ServerResponse) => {
  const chunks: Array<Buffer> = []
  request.on("data", (chunk: Buffer) => chunks.push(chunk))
  request.on("end", () => {
    const path = request.url ?? ""
    const text = Buffer.concat(chunks).toString("utf8")
    if (path.startsWith("/api/sandbox-skills")) {
      if (account.cloudSkills === undefined) {
        response.writeHead(409).end()
        return
      }
      const hash = path.split("/")[3]
      if (hash === undefined) {
        const skills = account.cloudSkills.map(({ name, hash: archived }) => ({
          name,
          hash: archived
        }))
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ skills }))
        return
      }
      const found = account.cloudSkills.find((skill) => skill.hash === hash)
      response.writeHead(found === undefined ? 404 : 200).end(found?.archive)
      return
    }
    const call: CloudCall = {
      method: request.method ?? "GET",
      path,
      body: text === "" ? undefined : (JSON.parse(text) as unknown),
      authorization: request.headers.authorization
    }
    account.cloudCalls.push(call)
    const answer = account.cloudAnswer(call)
    if (answer.body === undefined) response.writeHead(answer.status).end()
    else {
      response
        .writeHead(answer.status, { "content-type": "application/json" })
        .end(JSON.stringify(answer.body))
    }
  })
}

const listening = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no port")
  return `http://127.0.0.1:${address.port}`
}

export const startHosted = async (affinity?: Affinity): Promise<Hosted> => {
  const dataDir = mkdtempSync(join(tmpdir(), "codevisor-hosted-"))
  const account = new FakeAccount()
  const cloudServer = createServer((request, response) => serveCloud(account, request, response))
  account.cloudUrl = await listening(cloudServer)
  const jobs = makeExecutionJobs({ dataDir, timers: systemExecutionTimers })
  const grants: Grants = {
    open: async (token) => {
      const grant = Object.values(GRANTS).find((entry) => entry.clientId === token.clientId)!
      const runtime = account.runtime(grant)
      await runtime.ready()
      return runtime
    },
    sweep: () => undefined,
    close: () => undefined
  }
  const handler = makeHostedMcp({
    publicBaseUrl: PUBLIC_BASE_URL,
    access,
    grants,
    jobs,
    codeExecutor: makeCodeExecutor(),
    skills: await hostedSkillEntries(),
    ...(affinity === undefined ? {} : { affinity })
  })
  const server: Server = createServer((request, response) => void handler(request, response))
  const url = await listening(server)
  const clients: Array<Client> = []
  return {
    url,
    account,
    jobs,
    connect: async (token) => {
      const client = new Client({ name: "test", version: "1.0.0" })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
          requestInit: { headers: { authorization: `Bearer ${token}` } }
        })
      )
      clients.push(client)
      return client
    },
    close: async () => {
      for (const grant of Object.values(GRANTS)) jobs.cancelSession(grant.id)
      await Promise.all(clients.map((client) => client.close()))
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await new Promise<void>((resolve) => cloudServer.close(() => resolve()))
      rmSync(dataDir, { recursive: true, force: true })
    }
  }
}

export const execute = async (
  client: Client,
  code: string,
  timeoutMs?: number
): Promise<{ readonly text: string; readonly isError: boolean }> => {
  const result = await client.callTool({
    name: "execute",
    arguments: {
      description: "Test",
      code,
      ...(timeoutMs === undefined ? {} : { timeout_ms: timeoutMs })
    }
  })
  const block = result.content[0]
  return { text: block?.type === "text" ? block.text : "", isError: result.isError === true }
}

export const resultOf = (text: string): unknown => {
  const parsed: unknown = JSON.parse(text)
  return isRecord(parsed) ? parsed["result"] : undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
