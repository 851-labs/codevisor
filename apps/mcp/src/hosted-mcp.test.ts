import { GatewayChannelError } from "@codevisor/cloud-client"
import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"

import type { Affinity } from "./affinity.js"
import {
  execute,
  presence,
  PUBLIC_BASE_URL,
  resultOf,
  startHosted,
  type Hosted
} from "./hosted-test-support.js"

const running: Array<Hosted> = []
const jobHandle = z.object({ jobId: z.string(), status: z.string(), next: z.string() })

const hosted = async (affinity?: Affinity): Promise<Hosted> => {
  const instance = await startHosted(affinity)
  running.push(instance)
  return instance
}

afterEach(async () => {
  for (const instance of running.splice(0)) await instance.close()
})

describe("the hosted MCP", () => {
  it("introduces itself as Codevisor and offers execute and skills, with Codevisor Cloud as the current machine", async () => {
    const { connect } = await hosted()
    const client = await connect("token-claude")

    const { tools } = await client.listTools()
    const listed = await execute(
      client,
      `async () => (await machines.list()).items.map((m) => [m.machineId, m.name, m.isCurrent, m.online])`
    )
    const skill = await client.callTool({ name: "skills", arguments: { name: "execute" } })

    expect(client.getServerVersion()).toEqual({
      name: "codevisor",
      title: "Codevisor",
      version: "1.0.0",
      description: "Run agents, commands and tools on your Codevisor machines.",
      websiteUrl: "https://codevisor.dev",
      icons: [32, 64, 128, 256].map((size) => ({
        src: `${PUBLIC_BASE_URL}/icons/codevisor-${size}.png`,
        mimeType: "image/png",
        sizes: [`${size}x${size}`]
      }))
    })
    expect(tools.map((tool) => tool.name)).toEqual(["execute", "skills"])
    expect(tools[0]?.description).toContain(
      "You reach Codevisor from Claude through Codevisor Cloud"
    )
    expect(resultOf(listed.text)).toEqual([
      ["codevisor-cloud", "Codevisor Cloud", true, true],
      ["m-studio", "Studio", false, true]
    ])
    expect(JSON.stringify(skill.content)).toContain("Codevisor Cloud, which runs no tools itself")
  })

  it("runs a machine's tools on that machine, as the connected agent", async () => {
    const { connect, account } = await hosted()
    account.answer = async ({ path }) =>
      path === "codevisor.agents.start" ? { agentId: "a-1" } : { ran: path }
    const client = await connect("token-claude")

    const ran = await execute(
      client,
      `async () => (await machines.get("studio")).tools.linear.search({ q: "open" })`
    )
    const started = await execute(
      client,
      `async () => (await agents.start({ machine: "Studio", title: "T", prompt: "p", harness: "claude-code", checkout: "none" })).machine`
    )

    expect(resultOf(ran.text)).toEqual({ ran: "linear.search" })
    expect(resultOf(started.text)).toEqual({ machineId: "m-studio", name: "Studio" })
    expect(account.calls.map(({ deviceId, path, origin }) => ({ deviceId, path, origin }))).toEqual(
      [
        {
          deviceId: "device-studio",
          path: "linear.search",
          origin: { machineId: "connected-agent:grant-claude", machineName: "Claude" }
        },
        {
          deviceId: "device-studio",
          path: "codevisor.agents.start",
          origin: { machineId: "connected-agent:grant-claude", machineName: "Claude" }
        }
      ]
    )
  })

  it("asks for a machine instead of guessing one, and sends account tools to an online machine", async () => {
    const { connect, account } = await hosted()
    account.machines = [
      presence({ deviceId: "d-old", serverId: "m-a-old", name: "Old", connectedAgents: undefined }),
      presence(),
      presence({ deviceId: "d-off", serverId: "m-off", name: "Laptop", online: false })
    ]
    const client = await connect("token-claude")

    const unnamed = await execute(client, `async () => harnesses.list()`)
    const onCloud = await execute(client, `async () => machines.current.tools.linear.search({})`)
    const searched = await execute(
      client,
      `async () => machines.current.tools.search({ query: "x" })`
    )
    const plugins = await execute(client, `async () => plugins.list()`)
    const chat = await execute(client, `async () => agents.subscribe({ agentId: "a-1" })`)

    expect(unnamed).toMatchObject({ isError: true })
    expect(unnamed.text).toContain("harnesses.list runs on one of your machines; pass machine")
    expect(unnamed.text).toContain("Studio (m-studio, online), Laptop (m-off, offline)")
    expect(onCloud.text).toContain("linear.search isn't on Codevisor Cloud")
    expect(resultOf(searched.text)).toMatchObject({ items: [], total: 0 })
    expect(resultOf(plugins.text)).toEqual({ ran: "codevisor.plugins.list" })
    expect(account.calls.at(-1)?.deviceId).toBe("device-studio")
    expect(chat.text).toContain("agents.subscribe belongs to a Codevisor chat")
  })

  it("serves the skills one of the user's machines has, with their files, keeping the cloud's execute guide", async () => {
    const { connect, account } = await hosted()
    account.skills = [
      { name: "execute", summary: "Machine execute guide", builtin: true, text: "machine execute" },
      { name: "browser-use", summary: "Browse", builtin: true, text: "browser guide" },
      {
        name: "deploy",
        summary: "Ship the app",
        builtin: false,
        text: "Steps\n\nSupporting files: scripts/run.sh",
        files: { "scripts/run.sh": "echo ship" }
      },
      {
        name: "linear:triage",
        summary: "Triage Linear issues",
        builtin: false,
        text: "triage steps"
      }
    ]
    const client = await connect("token-claude")

    const { tools } = await client.listTools()
    const description = tools.find((tool) => tool.name === "skills")?.description ?? ""
    const text = async (args: Record<string, string>) => {
      const result = await client.callTool({ name: "skills", arguments: args })
      return JSON.stringify(result.content)
    }

    expect(description).toContain("- browser-use — Browse")
    expect(description).toContain("The user's skills:\n- deploy — Ship the app\n- linear:triage")
    expect(description).not.toContain("None of your machines is online")
    expect(await text({})).toContain("- linear:triage — Triage Linear issues")
    expect(await text({ name: "deploy" })).toContain("Supporting files: scripts/run.sh")
    expect(await text({ name: "deploy", file: "scripts/run.sh" })).toContain("echo ship")
    expect(await text({ name: "linear:triage" })).toContain("triage steps")
    expect(await text({ name: "execute" })).toContain("Codevisor Cloud, which runs no tools itself")
    expect(account.skillCalls.map(({ deviceId, path }) => `${deviceId} ${path}`)).toEqual([
      "device-studio describe.skills",
      "device-studio describe.skill",
      "device-studio describe.skill",
      "device-studio describe.skill"
    ])
  })

  it("falls back to Codevisor's built-in guides, and says so, when no machine is online", async () => {
    const { connect, account } = await hosted()
    account.machines = [presence({ online: false })]
    const client = await connect("token-claude")

    const { tools } = await client.listTools()
    const description = tools.find((tool) => tool.name === "skills")?.description ?? ""
    const listed = await client.callTool({ name: "skills", arguments: {} })
    const guide = await client.callTool({ name: "skills", arguments: { name: "codevisor" } })

    expect(description).toContain("None of your machines is online")
    expect(description).not.toContain("The user's skills:")
    expect(JSON.stringify(listed.content)).toContain("None of your machines is online")
    expect(guide.isError).not.toBe(true)
    expect(account.skillCalls).toEqual([])
  })

  it("reports a machine that goes offline mid-call", async () => {
    const { connect, account } = await hosted()
    account.answer = () => Promise.reject(new GatewayChannelError("in-flight", "peer-gone"))
    const client = await connect("token-claude")

    const lost = await execute(
      client,
      `async () => (await machines.get("studio")).tools.slow.run()`
    )

    expect(lost).toMatchObject({ isError: true })
    expect(lost.text).toContain("Lost connection to Studio mid-call")
  })

  it("says a call stopped because the app's access was revoked", async () => {
    const { connect, account } = await hosted()
    account.answer = () => {
      account.revoked.add("grant-claude")
      return Promise.reject(new GatewayChannelError("in-flight", "peer-gone"))
    }
    const client = await connect("token-claude")

    const stopped = await execute(
      client,
      `async () => (await machines.get("studio")).tools.slow.run()`
    )

    expect(stopped).toMatchObject({ isError: true })
    expect(stopped.text).toContain("Claude's access to Codevisor was revoked, so this call stopped")
  })

  it("hands back a job that only its own app can read", async () => {
    const { connect, account } = await hosted()
    const release = Promise.withResolvers<unknown>()
    account.answer = () => release.promise
    const claude = await connect("token-claude")
    const other = await connect("token-other")

    const handle = await execute(
      claude,
      `async () => (await machines.get("studio")).tools.slow.run()`,
      1_000
    )
    const { jobId, status, next } = jobHandle.parse(JSON.parse(handle.text))
    const stranger = await execute(other, `async () => jobs.get({ jobId: "${jobId}" })`)
    release.resolve("finished")
    const waited = await execute(claude, `async () => jobs.wait({ jobId: "${jobId}" })`)

    expect(status).toBe("running")
    expect(next).toContain(`jobs.wait({ jobId: "${jobId}" })`)
    expect(stranger.text).toContain(`Job not found: ${jobId}`)
    expect(resultOf(waited.text)).toMatchObject({
      timedOut: false,
      job: { jobId, state: "completed", result: "finished" }
    })
    expect(JSON.stringify(resultOf(waited.text))).not.toContain("outputPath")
  })

  it("answers where it is, lists and cancels its jobs, and names bad calls", async () => {
    const { connect, account } = await hosted()
    account.answer = () => new Promise(() => undefined)
    const client = await connect("token-claude")

    const context = await execute(client, `async () => context.current()`)
    const handle = await execute(
      client,
      `async () => (await machines.get("studio")).tools.slow.run()`,
      1_000
    )
    const { jobId } = jobHandle.parse(JSON.parse(handle.text))
    const listed = await execute(
      client,
      `async () => (await jobs.list()).items.map((job) => job.jobId)`
    )
    const cancelled = await execute(
      client,
      `async () => (await jobs.cancel({ jobId: "${jobId}" })).state`
    )
    const noJob = await execute(client, `async () => jobs.get({})`)
    const wrongMachine = await execute(
      client,
      `async () => agents.list({ machine: { machineId: "m-gone" } })`
    )

    expect(resultOf(context.text)).toEqual({
      externalClient: { name: "Claude" },
      machine: { machineId: "codevisor-cloud", name: "Codevisor Cloud" }
    })
    expect(resultOf(listed.text)).toEqual([jobId])
    expect(resultOf(cancelled.text)).toBe("cancelled")
    expect(noJob.text).toContain("Pass jobId")
    expect(wrongMachine.text).toContain(
      'No machine matches "m-gone". Machines: Studio (m-studio, online).'
    )
  })

  it("explains when no machine can take a call", async () => {
    const { connect, account } = await hosted()
    const client = await connect("token-claude")
    account.answer = async () => {
      account.unreachable = true
      return {}
    }

    const lost = await execute(
      client,
      `async () => { await plugins.list(); return plugins.list() }`
    )
    account.unreachable = false
    account.machines = []
    const none = await execute(client, `async () => plugins.list()`)

    expect(lost.text).toContain("Codevisor Cloud can't reach your machines: the cloud relay closed")
    expect(none.text).toContain("plugins.list needs one of your machines online")
    expect(none.text).toContain("No machines are connected to this account.")
  })

  it("sends an account's requests to the instance that holds its jobs", async () => {
    const { url, account } = await hosted({ owner: async () => "m-2" })
    const post = (headers: Record<string, string>) =>
      fetch(`${url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer token-claude",
          ...headers
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })

    const replayed = await post({})
    const arrived = await post({ "fly-replay-src": "instance=m-1" })
    account.unreachable = true
    const down = await post({ "fly-replay-src": "instance=m-1" })

    expect(replayed.status).toBe(307)
    expect(replayed.headers.get("fly-replay")).toBe("instance=m-2")
    expect(arrived.status).toBe(200)
    expect(down.status).toBe(503)
  })

  it("challenges a request without access and refuses a revoked grant", async () => {
    const { url, account } = await hosted()
    const post = (token?: string) =>
      fetch(`${url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` })
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })

    const anonymous = await post()
    const forged = await post("forged")
    account.revoked.add("grant-claude")
    const revoked = await post("token-claude")

    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${PUBLIC_BASE_URL}/.well-known/oauth-protected-resource/mcp", scope="codevisor offline_access"`
    )
    expect(forged.status).toBe(401)
    expect(forged.headers.get("www-authenticate")).toContain('error="invalid_token"')
    expect(revoked.status).toBe(401)
  })

  it("describes itself to OAuth clients and answers only POST on /mcp", async () => {
    const { url } = await hosted()

    const metadata = await (await fetch(`${url}/.well-known/oauth-protected-resource/mcp`)).json()
    const listen = await fetch(`${url}/mcp`)
    const elsewhere = await fetch(`${url}/nope`)
    const health = await fetch(`${url}/health`)

    expect(metadata).toEqual({
      resource: `${PUBLIC_BASE_URL}/mcp`,
      authorization_servers: [PUBLIC_BASE_URL],
      scopes_supported: ["codevisor", "offline_access"],
      bearer_methods_supported: ["header"],
      resource_name: "Codevisor",
      resource_documentation: "https://codevisor.dev/docs",
      resource_policy_uri: "https://codevisor.dev/privacy",
      resource_tos_uri: "https://codevisor.dev/terms"
    })
    expect(listen.status).toBe(405)
    expect(elsewhere.status).toBe(404)
    expect(health.status).toBe(200)
  })
})
