import type { IncomingMessage, ServerResponse } from "node:http"

import type { CodeExecutor } from "@codevisor/automation/code-execution"
import { AppConnectionError } from "@codevisor/cloud-client"
import {
  CODEVISOR_LINKS,
  CODEVISOR_NAME,
  codevisorIcons,
  HOSTED_MCP_PATH
} from "@codevisor/cloud-realtime"
import {
  cloudExecuteDescription,
  makeExecuteTool,
  pollJobInstructions,
  registerGatewayTools,
  runningJobFields,
  type ExecuteSession,
  type ExecutionJobs,
  type SkillEntry
} from "@codevisor/mcp/gateway-core"
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node"
import { McpServer } from "@modelcontextprotocol/server"

import {
  bearerToken,
  PROTECTED_RESOURCE_PATH,
  protectedResourceMetadata,
  unauthorizedChallenge,
  type AccessVerifier
} from "./access.js"
import { FLY_REPLAY_HEADER, FLY_REPLAY_SOURCE_HEADER, type Affinity } from "./affinity.js"
import type { GrantRuntime, Grants } from "./grants.js"
import { CODEVISOR_CLOUD, makeHostedInvoker } from "./hosted-calls.js"
import {
  bundledSkills,
  cloudSkills,
  catalogAnswer,
  catalogDescription,
  firstCatalog,
  machineSkills,
  type SkillCatalog,
  type SkillCatalogSource
} from "./hosted-skills.js"

const ROOT_RESOURCE_PATH = "/.well-known/oauth-protected-resource"

export const HOSTED_MCP_VERSION = "1.0.0"

const SKILL_CATALOG_TTL_MS = 30_000

export const hostedServerInfo = (publicBaseUrl: string) => ({
  name: "codevisor",
  title: CODEVISOR_NAME,
  version: HOSTED_MCP_VERSION,
  description: "Run agents, commands and tools on your Codevisor machines.",
  websiteUrl: CODEVISOR_LINKS.website,
  icons: codevisorIcons(publicBaseUrl).map((icon) => ({ ...icon, sizes: [...icon.sizes] }))
})

export interface HostedMcpOptions {
  readonly publicBaseUrl: string
  readonly access: AccessVerifier
  readonly grants: Grants
  readonly jobs: ExecutionJobs
  readonly codeExecutor: CodeExecutor
  readonly skills: ReadonlyArray<SkillEntry>
  readonly skillSources?: ReadonlyArray<SkillCatalogSource>
  readonly affinity?: Affinity
  readonly now?: () => number
}

export const makeHostedMcp = (options: HostedMcpOptions) => {
  const now = options.now ?? Date.now
  const executeTool = makeExecuteTool({ codeExecutor: options.codeExecutor, jobs: options.jobs })
  const skillSources = options.skillSources ?? [
    machineSkills,
    cloudSkills(options.skills),
    bundledSkills(options.skills)
  ]
  const catalogs = new Map<
    string,
    { readonly at: number; readonly catalog: Promise<SkillCatalog> }
  >()

  const skillCatalog = (runtime: GrantRuntime): Promise<SkillCatalog> => {
    const cached = catalogs.get(runtime.grant.id)
    if (cached !== undefined && now() - cached.at < SKILL_CATALOG_TTL_MS) return cached.catalog
    const catalog = firstCatalog(skillSources, runtime)
    catalogs.set(runtime.grant.id, { at: now(), catalog })
    return catalog
  }

  const session = (runtime: GrantRuntime): ExecuteSession => ({
    sessionId: runtime.grant.id,
    stillRunning: (job) =>
      JSON.stringify({
        ...runningJobFields(job),
        next: `This call is still running in the background as job ${job.jobId}; nothing was cancelled. ${pollJobInstructions(job.jobId)}`
      }),
    beginCall: (_args, execution) => ({
      invoker: makeHostedInvoker({ runtime, jobs: options.jobs, execution, now }),
      context: { machine: CODEVISOR_CLOUD },
      finish: async () => undefined
    })
  })

  const serve = async (
    runtime: GrantRuntime,
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> => {
    const server = new McpServer(hostedServerInfo(options.publicBaseUrl))
    const catalog = await skillCatalog(runtime)
    registerGatewayTools(server, {
      executeDescription: cloudExecuteDescription({ name: runtime.grant.clientName }),
      execute: executeTool(session(runtime)),
      skillsDescription: catalogDescription(catalog),
      skills: async ({ name, file }) => {
        const result = await catalogAnswer(catalog, name, file)
        return {
          ...(result.isError ? { isError: true } : {}),
          content: [{ type: "text" as const, text: result.text }]
        }
      }
    })
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    response.on("close", () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(request, response)
  }

  const handleMcp = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (request.method !== "POST") {
      response.writeHead(405, { allow: "POST" }).end()
      return
    }
    const authorization = request.headers.authorization
    const access = await options.access.verify(authorization)
    const token = bearerToken(authorization)
    if (access === undefined || token === undefined) {
      unauthorized(response, authorization === undefined ? undefined : "invalid_token")
      return
    }
    if (options.affinity !== undefined && request.headers[FLY_REPLAY_SOURCE_HEADER] === undefined) {
      const owner = await options.affinity.owner(access.userId)
      if (owner !== undefined) {
        response.writeHead(307, { [FLY_REPLAY_HEADER]: `instance=${owner}` }).end()
        return
      }
    }
    let runtime: GrantRuntime
    try {
      runtime = await options.grants.open(access, token)
    } catch (cause) {
      if (cause instanceof AppConnectionError && cause.reason === "revoked") {
        unauthorized(response, "invalid_token")
        return
      }
      json(response, 503, { error: "Codevisor Cloud can't reach your machines right now" })
      return
    }
    await serve(runtime, request, response)
  }

  const unauthorized = (response: ServerResponse, error: "invalid_token" | undefined): void => {
    response.writeHead(401, {
      "content-type": "application/json",
      "www-authenticate": unauthorizedChallenge(options.publicBaseUrl, error)
    })
    response.end(JSON.stringify({ error: error ?? "unauthorized" }))
  }

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? "/", "http://hosted-mcp").pathname
    try {
      if (path === "/health") {
        json(response, 200, { ok: true })
        return
      }
      if (path === PROTECTED_RESOURCE_PATH || path === ROOT_RESOURCE_PATH) {
        json(response, 200, protectedResourceMetadata(options.publicBaseUrl), {
          "cache-control": "public, max-age=3600"
        })
        return
      }
      if (path === HOSTED_MCP_PATH) {
        await handleMcp(request, response)
        return
      }
      json(response, 404, { error: "not found" })
    } catch (cause) {
      console.error("hosted MCP request failed", cause)
      if (!response.headersSent) json(response, 500, { error: "internal error" })
      else response.end()
    }
  }
}

const json = (
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void => {
  response.writeHead(status, { "content-type": "application/json", ...headers })
  response.end(JSON.stringify(body))
}
