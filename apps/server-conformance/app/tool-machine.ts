import { mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { decode, SessionSummary, TranscriptPage } from "@codevisor/api"
import { gatewayTransport } from "@codevisor/server/src/routes/gateway-test-support.js"
import type { CodevisorServerServices } from "@codevisor/server/src/server-context-types.js"
import {
  jsonRequest,
  makeServices,
  startWithApp,
  tempDirs
} from "@codevisor/server/src/test-support.js"
import { Client } from "@modelcontextprotocol/client"
import { Effect } from "effect"
import { expect, onTestFinished, vi } from "vitest"

import { override, parsed, shaped } from "./reading.js"

export interface Gateway {
  readonly url: string
  readonly bearerToken: string
}

export interface Answer {
  readonly isError?: boolean
  readonly content: ReadonlyArray<{
    readonly type: string
    readonly text?: string
    readonly data?: string
  }>
}

export const PATIENCE = { timeout: 7_000, interval: 25 }

export interface MachineOptions {
  readonly id?: string
  readonly project?: string
  readonly services?: Partial<CodevisorServerServices>
}

export const startMachine = async ({
  id = "server-a",
  project = "tools-project",
  services: more = {}
}: MachineOptions = {}) => {
  const { services, agents } = await makeServices(id)
  const gateways = new Map<string, Gateway>()
  const load = agents.loadAgentSession
  override(agents, {
    loadAgentSession: (...args) => {
      const gateway = args[5]
      if (gateway !== undefined) gateways.set(args[1], gateway)
      return load(...args)
    }
  })
  giveEachChatItsOwnAgent(agents)
  const server = await startWithApp({ ...services, ...more, agents }, undefined, { id })
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "codevisor-gateway-project-")))
  tempDirs.push(folder)
  const send = (method: string) => (path: string, body: object) =>
    jsonRequest(server, path, { method, body: JSON.stringify(body) })
  const post = send("POST")
  const get = async (path: string) => (await jsonRequest(server, path)).body
  await post("/v1/projects", { folderPath: folder, id: project, name: "Tools" })

  const newChat = async (title: string, picks: object = {}) =>
    decode(SessionSummary)(
      (await post("/v1/sessions", { projectId: project, harnessId: "codex", title, ...picks })).body
    )
  const ask = (chat: string, text: string) => post(`/v1/sessions/${chat}/prompt`, { text })
  const toolsOf = async (chat: string) => {
    gateways.clear()
    await ask(chat, "hello")
    const agent = await vi.waitFor(async () => {
      const { agentSessionId } = decode(SessionSummary)(
        shaped<{ session: unknown }>(await get(`/v1/sessions/${chat}`)).session
      )
      expect(gateways.has(agentSessionId ?? "")).toBe(true)
      return agentSessionId ?? ""
    }, PATIENCE)
    return openTools(gateways.get(agent)!)
  }
  const items = async (chat: string) =>
    decode(TranscriptPage)(await get(`/v1/sessions/${chat}/transcript`)).items
  return {
    server,
    services,
    folder,
    agents,
    post,
    patch: send("PATCH"),
    put: send("PUT"),
    get,
    newChat,
    ask,
    toolsOf,
    items
  }
}

const giveEachChatItsOwnAgent = (agents: Awaited<ReturnType<typeof makeServices>>["agents"]) => {
  const create = agents.createAgentSession
  let made = 0
  override(agents, {
    createAgentSession: (harness, folder, sink, ...rest) =>
      create(harness, folder, sink, ...rest).pipe(
        Effect.map((shared) => {
          made += 1
          const own = `${shared}-${made}`
          agents.sinks.set(own, sink)
          return own
        })
      )
  })
}

export const openTools = async (gateway: Gateway) => {
  const client = new Client({ name: "gateway-test", version: "1" })
  await client.connect(gatewayTransport(gateway))
  onTestFinished(() => client.close())
  const execute = async (code: string, more: object = {}): Promise<Answer> =>
    shaped<Answer>(
      await client.callTool({
        name: "execute",
        arguments: { description: "Try the tools", code, ...more }
      })
    )
  const result = async (code: string) => {
    const answer = await execute(code)
    if (answer.isError === true) throw new Error(answer.content[0]?.text)
    return parsed<{ result: unknown; logs: Array<string> }>(answer.content[0]?.text ?? "null")
  }
  return { client, execute, result }
}
