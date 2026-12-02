import { spawnSync } from "node:child_process"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { createServer as createHttpsServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { z } from "zod"

import { edgeRuleRef } from "../../ops/cloudflare.js"
import type { Simulation } from "./simulated-infra.js"

export interface SimulatedServers {
  readonly environment: Record<string, string>
  readonly stop: () => Promise<void>
}

export const startSimulatedServers = async (sim: Simulation): Promise<SimulatedServers> => {
  const directory = await mkdtemp(join(tmpdir(), "cutover-e2e-"))
  const tls = await certificates(directory, sim.target.host)
  const control = createServer((request, response) => void handle(sim, request, response))
  const fly = createHttpsServer(
    tls,
    (request, response) => void answerProbe(response, sim.infra.probe.flyOrigin(pathOf(request)))
  )
  const controlUrl = `http://127.0.0.1:${await listen(control)}`
  const flyUrl = `https://127.0.0.1:${await listen(fly)}`
  await writeShims(directory, controlUrl)
  return {
    environment: {
      PATH: `${directory}:${process.env.PATH ?? ""}`,
      NODE_EXTRA_CA_CERTS: join(directory, "ca.pem"),
      CLOUDFLARE_API_TOKEN: "simulated-token",
      CLOUDFLARE_ACCOUNT_ID: "acct",
      CLOUDFLARE_API_BASE: `${controlUrl}/client/v4`,
      CUTOVER_HOST_ORIGIN: controlUrl,
      CUTOVER_FLY_ORIGIN: flyUrl,
      CUTOVER_HOST: sim.target.host,
      CUTOVER_WORKER: sim.target.script,
      CUTOVER_FLY_APP: sim.target.flyApp,
      RELAY_MAP: "[]"
    },
    stop: async () => {
      await Promise.all([close(control), close(fly)])
      await rm(directory, { recursive: true, force: true })
    }
  }
}

const handle = async (sim: Simulation, request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", "http://simulation")
  const body = await bodyOf(request)
  if (url.pathname === "/__command") return answerCommand(sim, response, body)
  if (url.pathname.startsWith("/client/v4/"))
    return answerCloudflare(sim, request.method ?? "GET", url, body, response)
  return answerProbe(response, sim.infra.probe.host(url.pathname))
}

const answerProbe = async (
  response: ServerResponse,
  result: Promise<{ status: number; body: unknown }>
) => {
  const { status, body } = await result
  response.writeHead(status, {
    "content-type": typeof body === "string" ? "text/plain" : "application/json"
  })
  response.end(typeof body === "string" ? body : JSON.stringify(body))
}

interface RealAnswer {
  readonly method: string
  readonly path: RegExp
  readonly status: 200 | 204
  readonly seen: string
}

export const REAL_ANSWERS: ReadonlyArray<RealAnswer> = [
  { method: "GET", path: /^\/zones$/, status: 200, seen: "every preflight" },
  {
    method: "GET",
    path: /^\/accounts\/[^/]+\/tokens\/verify$/,
    status: 200,
    seen: "every preflight"
  },
  { method: "GET", path: /^\/zones\/[^/]+\/settings\/ssl$/, status: 200, seen: "every preflight" },
  { method: "GET", path: /^\/zones\/[^/]+\/dns_records$/, status: 200, seen: "every preflight" },
  { method: "POST", path: /^\/zones\/[^/]+\/dns_records$/, status: 200, seen: "every preflight" },
  {
    method: "DELETE",
    path: /^\/zones\/[^/]+\/dns_records\/[^/]+$/,
    status: 200,
    seen: "every preflight"
  },
  {
    method: "GET",
    path: /^\/zones\/[^/]+\/workers\/routes$/,
    status: 200,
    seen: "switch 46795312173"
  },
  {
    method: "POST",
    path: /^\/zones\/[^/]+\/workers\/routes$/,
    status: 200,
    seen: "every preflight"
  },
  {
    method: "DELETE",
    path: /^\/zones\/[^/]+\/workers\/routes\/[^/]+$/,
    status: 200,
    seen: "every preflight"
  },
  {
    method: "GET",
    path: /^\/accounts\/[^/]+\/workers\/domains$/,
    status: 200,
    seen: "every preflight"
  },
  {
    method: "DELETE",
    path: /^\/accounts\/[^/]+\/workers\/domains\/[^/]+$/,
    status: 204,
    seen: "switch 46795312173"
  },
  {
    method: "PUT",
    path: /^\/accounts\/[^/]+\/workers\/scripts\/[^/]+\/domains\/records$/,
    status: 200,
    seen: "every wrangler deploy of the combined Worker"
  },
  { method: "GET", path: /^\/zones\/[^/]+\/rulesets$/, status: 200, seen: "every preflight" },
  {
    method: "GET",
    path: /^\/zones\/[^/]+\/rulesets\/phases\/[^/]+\/entrypoint$/,
    status: 200,
    seen: "preflight --strict"
  },
  {
    method: "PUT",
    path: /^\/zones\/[^/]+\/rulesets\/phases\/[^/]+\/entrypoint$/,
    status: 200,
    seen: "unconfirmed"
  },
  {
    method: "POST",
    path: /^\/zones\/[^/]+\/rulesets\/[^/]+\/rules$/,
    status: 200,
    seen: "unconfirmed"
  },
  {
    method: "PATCH",
    path: /^\/zones\/[^/]+\/rulesets\/[^/]+\/rules\/[^/]+$/,
    status: 200,
    seen: "unconfirmed"
  },
  {
    method: "PATCH",
    path: /^\/zones\/[^/]+\/managed_headers$/,
    status: 200,
    seen: "prepare 46792701295"
  }
]

const answerCloudflare = async (
  sim: Simulation,
  method: string,
  url: URL,
  body: string,
  response: ServerResponse
) => {
  const path = url.pathname.replace("/client/v4", "")
  const real = REAL_ANSWERS.find((answer) => answer.method === method && answer.path.test(path))
  const reply = (status: number, payload: unknown) => {
    response.writeHead(status, { "content-type": "application/json" })
    response.end(JSON.stringify(payload))
  }
  try {
    if (real === undefined) throw new Error(`no recorded real answer for ${method} ${path}`)
    const result = await cloudflare(sim, method, url, body === "" ? undefined : JSON.parse(body))
    if (result === notFound)
      return reply(404, {
        success: false,
        errors: [{ code: 10007, message: "not found" }],
        result: null
      })
    if (real.status === 204) {
      response.writeHead(204)
      return response.end()
    }
    reply(200, { success: true, errors: null, messages: null, result })
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    const code = Number(/^(\d+):/.exec(message)?.[1] ?? 1004)
    reply(400, { success: false, errors: [{ code, message }], messages: [], result: null })
  }
}

const notFound = Symbol("not found")

const cloudflare = async (
  sim: Simulation,
  method: string,
  url: URL,
  body: unknown
): Promise<unknown> => {
  const edge = sim.infra.edge
  const path = url.pathname.replace("/client/v4", "")
  const route = `${method} ${path}`
  if (route === "GET /zones") return [{ id: "zone" }]
  if (path.endsWith("/tokens/verify")) return { status: "active" }
  if (route === "GET /zones/zone/settings/ssl") return { value: sim.state.sslMode }
  if (route === "GET /zones/zone/rulesets") return []
  if (route === "PATCH /zones/zone/managed_headers") return edge.enableVisitorLocation()
  if (route === "GET /zones/zone/dns_records")
    return dnsRecords(sim, url.searchParams.get("name") ?? "")
  if (route === "POST /zones/zone/dns_records") return createDnsRecord(sim, DnsBody.parse(body))
  if (method === "DELETE" && path.startsWith("/zones/zone/dns_records/"))
    return deleteDnsRecord(sim, path)
  if (route === "GET /zones/zone/workers/routes") return edge.routes()
  if (route === "POST /zones/zone/workers/routes")
    return createRoute(sim, RouteBody.parse(body).pattern)
  if (method === "DELETE" && path.startsWith("/zones/zone/workers/routes/"))
    return deleteRoute(sim, path)
  if (route === "GET /accounts/acct/workers/domains")
    return customDomains(sim, url.searchParams.get("hostname"))
  if (route === `PUT /accounts/acct/workers/scripts/${sim.target.script}/domains/records`)
    return attachDomain(sim, DomainRecordsBody.parse(body))
  if (method === "DELETE" && path.startsWith("/accounts/acct/workers/domains/"))
    return edge.detachCustomDomain(lastSegment(path))
  if (path === "/zones/zone/rulesets/phases/http_request_late_transform/entrypoint")
    return edgeRuleset(sim, method, body)
  if (path.startsWith("/zones/zone/rulesets/rs/rules"))
    return edge.setEdgeSecretRule(edgeSecretOf(RuleBody.parse(body)))
  throw new Error(`the simulation doesn't know ${route}`)
}

const attachDomain = async (sim: Simulation, body: z.infer<typeof DomainRecordsBody>) => {
  if (!body.override_existing_dns_record || body.origins[0]?.hostname !== sim.target.host)
    throw new Error("100117: the hostname already has DNS records")
  await sim.infra.edge.attachCustomDomain()
  return [{ hostname: sim.target.host, service: sim.target.script }]
}

const dnsRecords = async (sim: Simulation, name: string) => {
  if (name === sim.target.host) return sim.infra.edge.hostRecords()
  const target = sim.state.acmeRecords.get(name)
  return target === undefined
    ? []
    : [{ id: `acme-${name}`, type: "CNAME", content: target, proxied: false }]
}

const createDnsRecord = async (
  sim: Simulation,
  body: { type: string; name: string; content: string }
) => {
  if (body.type === "TXT") return { id: "preflight-txt" }
  if (body.name === sim.target.host) {
    await sim.infra.edge.createOriginRecord()
    return { id: "origin" }
  }
  await sim.infra.edge.ensureDnsOnlyCname(body.name, body.content)
  return { id: `acme-${body.name}` }
}

const deleteDnsRecord = async (sim: Simulation, path: string) => {
  const id = lastSegment(path)
  if (id === "preflight-txt" || id.startsWith("acme-")) return { id }
  await sim.infra.edge.deleteRecord(id)
  return { id }
}

const createRoute = async (sim: Simulation, pattern: string) => {
  if (pattern.includes("__codevisor-cutover-preflight")) return { id: "preflight-route" }
  await sim.infra.edge.createRoute(pattern)
  return { id: "route" }
}

const deleteRoute = async (sim: Simulation, path: string) => {
  const id = lastSegment(path)
  if (id !== "preflight-route") await sim.infra.edge.deleteRoute(id)
  return { id }
}

const customDomains = async (sim: Simulation, hostname: string | null) => {
  if (hostname === null) return []
  const id = await sim.infra.edge.customDomainId()
  return id === undefined ? [] : [{ id, service: sim.target.script, hostname }]
}

const edgeRuleset = async (sim: Simulation, method: string, body: unknown) => {
  if (method === "GET") {
    return sim.state.edgeRuleSecret === undefined
      ? notFound
      : { id: "rs", rules: [{ id: "rule", ref: edgeRuleRef(sim.target) }] }
  }
  await sim.infra.edge.setEdgeSecretRule(edgeSecretOf(EntrypointBody.parse(body).rules[0]!))
  return { id: "rs" }
}

const DomainRecordsBody = z.object({
  override_existing_dns_record: z.boolean(),
  origins: z.array(z.object({ hostname: z.string() }))
})
const RuleBody = z.object({
  action_parameters: z.object({
    headers: z.object({ "x-codevisor-edge": z.object({ value: z.string() }) })
  })
})
const EntrypointBody = z.object({ rules: z.array(RuleBody).min(1) })
const DnsBody = z.object({ type: z.string(), name: z.string(), content: z.string() })
const RouteBody = z.object({ pattern: z.string() })
const CommandBody = z.object({ tool: z.string(), args: z.array(z.string()), input: z.string() })

const edgeSecretOf = (rule: z.infer<typeof RuleBody>): string =>
  rule.action_parameters.headers["x-codevisor-edge"].value

const answerCommand = async (sim: Simulation, response: ServerResponse, body: string) => {
  const { tool, args, input } = CommandBody.parse(JSON.parse(body))
  try {
    const stdout = await runTool(sim, tool, args, input)
    response.end(JSON.stringify({ code: 0, stdout }))
  } catch (cause) {
    response.end(
      JSON.stringify({ code: 1, stderr: cause instanceof Error ? cause.message : String(cause) })
    )
  }
}

const runTool = (sim: Simulation, tool: string, args: string[], input: string): Promise<string> => {
  if (tool === "wrangler") return wrangler(sim, args)
  return flyctl(sim, args, input)
}

const wrangler = async (sim: Simulation, args: string[]): Promise<string> => {
  const versions = sim.infra.versions
  const [group, action, first] = args
  const flag = (name: string) => args[args.indexOf(`--${name}`) + 1] ?? ""
  if (group === "deployments" && action === "status") {
    return JSON.stringify({
      versions: (await versions.active()).map((id) => ({ version_id: id, percentage: 100 }))
    })
  }
  if (group === "versions" && action === "list") {
    return JSON.stringify(
      [...sim.state.versions].map(([id, version], index) => ({
        id,
        metadata: { created_on: new Date(index * 1000).toISOString() },
        annotations: { "workers/tag": version.tag, "workers/message": version.message }
      }))
    )
  }
  if (group === "versions" && action === "view") {
    return JSON.stringify({
      id: first,
      annotations: { "workers/message": await versions.message(first ?? "") }
    })
  }
  if (group === "versions" && action === "upload") {
    const vars = Object.fromEntries(
      args.flatMap((value, index) =>
        args[index - 1] === "--var" ? [value.split(/:(.*)/s).slice(0, 2)] : []
      )
    )
    return `Uploaded ${sim.target.script}\nWorker Version ID: ${await versions.upload(vars, flag("message"))}\n`
  }
  if (group === "versions" && action === "deploy") {
    await versions.deploy((first ?? "").replace(/@100%$/, ""), flag("message"))
    return "Deployed\n"
  }
  throw new Error(`the simulation doesn't know wrangler ${args.join(" ")}`)
}

const flyctl = async (sim: Simulation, args: string[], input: string): Promise<string> => {
  const fly = sim.infra.fly
  const [group, action] = args
  if (group === "secrets" && action === "list")
    return JSON.stringify((await fly.secretNames()).map((name) => ({ name })))
  if (group === "secrets" && action === "import") {
    for (const match of input.matchAll(/^([A-Z_]+)="""([\s\S]*?)"""$/gm))
      await fly.stageSecret(match[1]!, match[2]!)
    return ""
  }
  if (group === "secrets" && action === "deploy") {
    await fly.applySecrets()
    return ""
  }
  if (group === "certs" && (action === "add" || action === "show")) {
    return JSON.stringify({
      hostname: sim.target.host,
      dns_requirements: { acme_challenge: await fly.certificateChallenge() }
    })
  }
  throw new Error(`the simulation doesn't know flyctl ${args.join(" ")}`)
}

const writeShims = async (directory: string, controlUrl: string) => {
  const shim = (tool: string, skip: number) => `#!/usr/bin/env node
let input = ""
process.stdin.on("data", (chunk) => (input += chunk))
process.stdin.on("end", async () => {
  const response = await fetch(${JSON.stringify(`${controlUrl}/__command`)}, {
    method: "POST",
    body: JSON.stringify({ tool: ${JSON.stringify(tool)}, args: process.argv.slice(${2 + skip}), input })
  })
  const result = await response.json()
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  process.exit(result.code)
})
if (process.stdin.isTTY || process.stdin.readableEnded) process.stdin.emit("end")
`
  await writeFile(join(directory, "bunx"), shim("wrangler", 1))
  await writeFile(join(directory, "flyctl"), shim("flyctl", 0))
  await chmod(join(directory, "bunx"), 0o755)
  await chmod(join(directory, "flyctl"), 0o755)
}

const certificates = async (directory: string, host: string) => {
  const openssl = (args: string[]) => {
    const result = spawnSync("openssl", args, { cwd: directory, stdio: "ignore" })
    if (result.status !== 0) throw new Error(`openssl ${args[0]} failed`)
  }
  await writeFile(join(directory, "san.ext"), `subjectAltName=DNS:${host},IP:127.0.0.1\n`)
  openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem",
    "-days",
    "1",
    "-subj",
    "/CN=cutover-test-ca"
  ])
  openssl([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "leaf.key",
    "-out",
    "leaf.csr",
    "-subj",
    `/CN=${host}`
  ])
  openssl([
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "leaf.pem",
    "-days",
    "1",
    "-extfile",
    "san.ext"
  ])
  return {
    key: await readFile(join(directory, "leaf.key")),
    cert: await readFile(join(directory, "leaf.pem"))
  }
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
  new URL(request.url ?? "/", "https://fly").pathname

const lastSegment = (path: string): string => path.split("/").at(-1) ?? ""
