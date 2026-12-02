import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { z } from "zod"

import type { ProbeResult } from "../../ops/model.js"
import type { SimulatedCloud } from "./simulated-cloud.js"

export interface SimulatedServers {
  readonly environment: Record<string, string>
  readonly deployedFiles: string[]
  readonly stop: () => Promise<void>
}

interface RealAnswer {
  readonly method: string
  readonly path: RegExp
  readonly status: 200 | 204
  readonly seen: string
}

export const REAL_ANSWERS: ReadonlyArray<RealAnswer> = [
  { method: "GET", path: /^\/zones$/, status: 200, seen: "every cutover preflight" },
  {
    method: "GET",
    path: /^\/accounts\/[^/]+\/workers\/domains$/,
    status: 200,
    seen: "every cutover preflight"
  },
  {
    method: "GET",
    path: /^\/zones\/[^/]+\/dns_records$/,
    status: 200,
    seen: "every cutover preflight"
  },
  {
    method: "GET",
    path: /^\/zones\/[^/]+\/rulesets\/phases\/[^/]+\/entrypoint$/,
    status: 200,
    seen: "cutover preflight --strict"
  }
]

export const startSimulatedServers = async (cloud: SimulatedCloud): Promise<SimulatedServers> => {
  const directory = await mkdtemp(join(tmpdir(), "realtime-ops-e2e-"))
  const deployedFiles: string[] = []
  const control = createServer((request, response) => {
    void handle(cloud, deployedFiles, request, response).catch((cause: unknown) => {
      response.writeHead(500)
      response.end(String(cause))
    })
  })
  const fly = createServer((request, response) =>
    answer(response, () => cloud.fly(pathOf(request), headersOf(request)))
  )
  const controlUrl = `http://127.0.0.1:${await listen(control)}`
  const flyUrl = `http://127.0.0.1:${await listen(fly)}`
  await writeShims(directory, controlUrl)
  return {
    environment: {
      PATH: `${directory}:${process.env.PATH ?? ""}`,
      CLOUDFLARE_API_TOKEN: "simulated-token",
      CLOUDFLARE_ACCOUNT_ID: "acct",
      CLOUDFLARE_API_BASE: `${controlUrl}/client/v4`,
      OPS_HOST_ORIGIN: controlUrl,
      OPS_FLY_ORIGIN: flyUrl,
      RELAY_MAP: "[]"
    },
    deployedFiles,
    stop: async () => {
      await Promise.all([close(control), close(fly)])
      await rm(directory, { recursive: true, force: true })
    }
  }
}

const handle = async (
  cloud: SimulatedCloud,
  deployedFiles: string[],
  request: IncomingMessage,
  response: ServerResponse
) => {
  const url = new URL(request.url ?? "/", "http://simulation")
  const body = await bodyOf(request)
  if (url.pathname === "/__command") return answerCommand(cloud, deployedFiles, response, body)
  if (url.pathname.startsWith("/client/v4/")) {
    return answerCloudflare(cloud, request.method ?? "GET", url, response)
  }
  return answer(response, () => cloud.host(url.pathname))
}

const answer = (response: ServerResponse, probe: () => ProbeResult) => {
  try {
    const { status, body, timing } = probe()
    response.writeHead(status, {
      "content-type": typeof body === "string" ? "text/plain" : "application/json",
      ...(timing === undefined ? {} : { "server-timing": `cloud-forward;dur=${timing}` })
    })
    response.end(typeof body === "string" ? body : JSON.stringify(body))
  } catch {
    response.destroy()
  }
}

const answerCloudflare = (
  cloud: SimulatedCloud,
  method: string,
  url: URL,
  response: ServerResponse
) => {
  const path = url.pathname.replace("/client/v4", "")
  const real = REAL_ANSWERS.find((entry) => entry.method === method && entry.path.test(path))
  const reply = (status: number, payload: unknown) => {
    response.writeHead(status, { "content-type": "application/json" })
    response.end(JSON.stringify(payload))
  }
  if (real === undefined) {
    return reply(400, {
      success: false,
      errors: [{ code: 1004, message: `no recorded real answer for ${method} ${path}` }],
      messages: [],
      result: null
    })
  }
  const result = cloudflareResult(cloud, path, url.searchParams)
  reply(real.status, { success: true, errors: null, messages: null, result })
}

const cloudflareResult = (cloud: SimulatedCloud, path: string, search: URLSearchParams) => {
  if (path === "/zones") return [{ id: "zone" }]
  if (path.endsWith("/workers/domains")) {
    const attached = [
      ...(cloud.state.domainService === undefined
        ? []
        : [{ id: "domain", hostname: cloud.target.host, service: cloud.state.domainService }]),
      ...[...cloud.state.otherDomains].map(([hostname, service]) => ({
        id: `domain-${hostname}`,
        hostname,
        service
      }))
    ]
    const hostname = search.get("hostname")
    const service = search.get("service")
    return attached.filter(
      (domain) =>
        (hostname === null || domain.hostname === hostname) &&
        (service === null || domain.service === service)
    )
  }
  if (path.endsWith("/entrypoint")) return { id: "rs", rules: [] }
  return search.get("name") === cloud.target.host ? cloud.state.records : []
}

const CommandBody = z.object({ tool: z.string(), args: z.array(z.string()) })

const DeployedConfig = z.looseObject({
  name: z.string(),
  main: z.string().optional(),
  routes: z.array(z.object({ pattern: z.string(), custom_domain: z.literal(true) })).min(1)
})

const answerCommand = async (
  cloud: SimulatedCloud,
  deployedFiles: string[],
  response: ServerResponse,
  body: string
) => {
  const { tool, args } = CommandBody.parse(JSON.parse(body))
  try {
    let stdout = ""
    if (tool === "flyctl") stdout = flyctl(cloud, args)
    else stdout = await wrangler(cloud, deployedFiles, args)
    response.end(JSON.stringify({ code: 0, stdout }))
  } catch (cause) {
    response.end(
      JSON.stringify({ code: 1, stderr: cause instanceof Error ? cause.message : String(cause) })
    )
  }
}

const wrangler = async (
  cloud: SimulatedCloud,
  deployedFiles: string[],
  args: string[]
): Promise<string> => {
  const flag = (name: string) => args[args.indexOf(`--${name}`) + 1] ?? ""
  const [command, action, first] = args
  const named = () => {
    if (flag("name") !== cloud.target.script) throw new Error(`no Worker ${flag("name")}`)
  }
  if (command === "deploy") {
    deployedFiles.push(flag("config"), flag("secrets-file"))
    const config = DeployedConfig.parse(JSON.parse(await readFile(flag("config"), "utf8")))
    if (config.name !== cloud.target.script || config.routes[0]?.pattern !== cloud.target.host) {
      throw new Error(`refusing a deploy aimed at ${config.name} on ${config.routes[0]?.pattern}`)
    }
    const secrets = z
      .record(z.string(), z.string())
      .parse(JSON.parse(await readFile(flag("secrets-file"), "utf8")))
    const standIn = config.main === "ops/rehearsal/stand-in.ts"
    cloud.state.domainService = cloud.target.script
    cloud.state.deleted = false
    const id = cloud.deploy({ kind: standIn ? "combined" : "realtime", config, secrets })
    return `Uploaded ${config.name}\nDeployed ${config.name} triggers\nCurrent Version ID: ${id}\n`
  }
  if (command === "deployments" && action === "status") {
    named()
    return JSON.stringify({ versions: [{ version_id: cloud.state.deployed, percentage: 100 }] })
  }
  if (command === "versions" && action === "deploy") {
    named()
    cloud.activate((first ?? "").replace(/@100%$/, ""))
    return "Deployed\n"
  }
  if (command === "delete") {
    named()
    cloud.state.deleted = true
    cloud.state.domainService = undefined
    cloud.state.records = []
    cloud.events.push("delete Worker")
    return "Deleted\n"
  }
  throw new Error(`the simulation doesn't know wrangler ${args.join(" ")}`)
}

const flyctl = (cloud: SimulatedCloud, args: string[]): string => {
  if (args[0] === "certs" && args[1] === "remove" && args[2] === cloud.target.apiHost) {
    cloud.events.push(`remove certificate ${cloud.target.apiHost}`)
    return ""
  }
  throw new Error(`the simulation doesn't know flyctl ${args.join(" ")}`)
}

const writeShims = async (directory: string, controlUrl: string) => {
  const shim = (tool: string, skip: number) => `#!/usr/bin/env node
const response = await fetch(${JSON.stringify(`${controlUrl}/__command`)}, {
  method: "POST",
  body: JSON.stringify({ tool: ${JSON.stringify(tool)}, args: process.argv.slice(${2 + skip}) })
})
const result = await response.json()
if (result.stdout) process.stdout.write(result.stdout)
if (result.stderr) process.stderr.write(result.stderr)
process.exit(result.code)
`
  await writeFile(join(directory, "bunx"), shim("wrangler", 1))
  await writeFile(join(directory, "flyctl"), shim("flyctl", 0))
  await chmod(join(directory, "flyctl"), 0o755)
  await chmod(join(directory, "bunx"), 0o755)
}

const listen = (server: Server): Promise<number> =>
  new Promise((resolve, reject) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address !== null && typeof address === "object") resolve(address.port)
      else reject(new Error("the simulated server has no port"))
    })
  )

const close = (server: Server): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()))

const bodyOf = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let body = ""
    request.on("data", (chunk) => (body += String(chunk)))
    request.on("end", () => resolve(body))
  })

const pathOf = (request: IncomingMessage): string =>
  new URL(request.url ?? "/", "http://fly").pathname

const headersOf = (request: IncomingMessage): Record<string, string> =>
  Object.fromEntries(
    Object.entries(request.headers).flatMap(([name, value]) =>
      typeof value === "string" ? [[name, value]] : []
    )
  )
