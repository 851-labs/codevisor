import { fileURLToPath } from "node:url"

import {
  closeFakePlugins,
  skillFixture,
  startFakePlugin
} from "@codevisor/mcp/src/mcp-plugin-test-support.js"
import { fakeOAuthMcpServer } from "@codevisor/server/src/infra/mcp-oauth-test-support.js"
import { afterEach, describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const TOOLS = fileURLToPath(new URL("stand-ins/tools.mjs", import.meta.url))
const REAL_TIME = {
  now: Date.now,
  setTimeout: (callback: () => void, delayMs: number) => {
    const timer = setTimeout(callback, delayMs)
    return () => clearTimeout(timer)
  }
}

interface Server {
  readonly id: string
  readonly name: string
  readonly connectionState: string
  readonly toolCount: number
  readonly detail?: string
}

type Machine = Awaited<ReturnType<typeof startMachine>>

const serverNamed = async (machine: Machine, name: string): Promise<Server> => {
  const servers = shaped<ReadonlyArray<Server>>(await machine.get("/v1/mcps"))
  const found = servers.find((server) => server.name === name)
  if (found === undefined) throw new Error(`No server named ${name}`)
  return found
}

const settled = (machine: Machine, name: string, state: string): Promise<Server> =>
  vi.waitFor(async () => {
    const server = await serverNamed(machine, name)
    expect(server).toMatchObject({ connectionState: state })
    return server
  }, PATIENCE)

const addLocalTools = async (machine: Machine, more: object = {}) =>
  shaped<Server>(
    (
      await machine.post("/v1/mcps", {
        name: "Greeter",
        transport: "stdio",
        command: process.execPath,
        args: [TOOLS],
        env: { GREETING: "Good evening" },
        authType: "none",
        ...more
      })
    ).body
  )

const signIn = async (
  machine: Machine,
  provider: Awaited<ReturnType<typeof fakeOAuthMcpServer>>,
  id: string
) => {
  const started = await machine.post(`/v1/mcps/${id}/oauth-start`, {})
  expect(started.status).toBe(201)
  const { authorizationUrl } = shaped<{ authorizationUrl: string }>(started.body)
  const { code, state, issuer } = provider.approve(authorizationUrl)
  const answer = new URLSearchParams({ code, state, iss: issuer })
  const page = await fetch(`${machine.server.url}/v1/mcps/oauth/callback?${answer}`)
  expect([page.status, await page.text()]).toEqual([
    200,
    expect.stringContaining("Authorization complete")
  ])
}

afterEach(closeFakePlugins)

describe("tool servers on the Blood server", () => {
  it("runs a local tool server and lets an agent call it", async () => {
    const machine = await startMachine()
    const added = await addLocalTools(machine)
    const ready = await settled(machine, "Greeter", "connected")

    expect(ready).toMatchObject({ id: added.id, toolCount: 3, environmentNames: ["GREETING"] })
    expect(await machine.get(`/v1/mcps/${added.id}/tools`)).toMatchObject([
      { serverId: added.id, serverName: "Greeter", name: "greet", description: "Greets somebody" },
      { name: "where" },
      { name: "leave" }
    ])

    const chat = await machine.newChat("Lead")
    const { result, execute } = await machine.toolsOf(chat.id)
    const greeted = await result(`async () => {
      const hits = await machines.current.tools.search({ query: "greet somebody" })
      const answer = await machines.current.tools["${added.id}.greet"]({ name: "Ada" })
      return { paths: hits.items.map((hit) => hit.path), answer }
    }`)
    const wrong = await execute(
      `async () => machines.current.tools["${added.id}.greet"]({ nom: "Ada" })`
    )

    expect(greeted.result).toMatchObject({ paths: expect.arrayContaining([`${added.id}.greet`]) })
    expect(JSON.stringify(greeted.result)).toContain("Good evening, Ada!")
    expect(wrong).toMatchObject({ isError: true })
  })

  it("starts a tool server again after it stops by itself", async () => {
    const machine = await startMachine()
    const added = await addLocalTools(machine)
    await settled(machine, "Greeter", "connected")
    const chat = await machine.newChat("Lead")
    const { result } = await machine.toolsOf(chat.id)

    await result(`async () => machines.current.tools["${added.id}.leave"]({})`)
    const again = await vi.waitFor(
      () => result(`async () => machines.current.tools["${added.id}.greet"]({ name: "Bo" })`),
      PATIENCE
    )

    expect(JSON.stringify(again.result)).toContain("Good evening, Bo!")
  })

  it("says why a tool server can't start", async () => {
    const machine = await startMachine()
    await addLocalTools(machine, {
      name: "Broken",
      args: ["-e", "console.error('no licence'); process.exit(4)"]
    })

    const broken = await settled(machine, "Broken", "error")

    expect(broken.detail).toContain("no licence")
  })

  it("hides servers that are off for a chat, a project or this machine", async () => {
    const machine = await startMachine()
    const { id } = await addLocalTools(machine)
    await settled(machine, "Greeter", "connected")
    const chat = await machine.newChat("Lead")
    const other = await machine.newChat("Other")
    const tools = await machine.toolsOf(chat.id)
    const otherTools = await machine.toolsOf(other.id)
    const call = `async () => machines.current.tools["${id}.greet"]({ name: "Cy" })`

    await machine.patch(`/v1/sessions/${chat.id}/mcps/${id}`, { enabled: false })
    expect(await tools.execute(call)).toMatchObject({ isError: true })
    expect(JSON.stringify(await otherTools.execute(call))).toContain("Good evening, Cy!")

    await machine.patch(`/v1/projects/tools-project/mcps/${id}`, { enabled: false })
    expect(await otherTools.execute(call)).toMatchObject({ isError: true })

    await machine.patch(`/v1/sessions/${chat.id}/mcps/${id}`, { enabled: true })
    await machine.put(`/v1/mcps/${id}/machine-state`, { enabled: false })
    expect(await machine.get(`/v1/mcps/${id}/machine-state`)).toMatchObject({ disabledHere: true })
    expect(await tools.execute(call)).toMatchObject({ isError: true })
  })

  it("signs in to a tool server, renews the sign-in and notices when it's revoked", async () => {
    const provider = await fakeOAuthMcpServer(REAL_TIME)
    const machine = await startMachine()
    const { id } = shaped<Server>(
      (
        await machine.post("/v1/mcps", {
          name: "Issues",
          transport: "http",
          url: provider.url,
          authType: "oauth"
        })
      ).body
    )
    await settled(machine, "Issues", "needsAuthorization")

    await signIn(machine, provider, id)
    await settled(machine, "Issues", "connected")

    const chat = await machine.newChat("Lead")
    const { result, execute } = await machine.toolsOf(chat.id)
    const whoami = `async () => machines.current.tools["${id}.whoami"]({})`
    expect(JSON.stringify((await result(whoami)).result)).toContain("grant-")

    provider.invalidateAccessTokens()
    expect(JSON.stringify((await result(whoami)).result)).toContain("grant-")
    expect(provider.refreshAttempts.map((attempt) => attempt.outcome)).toEqual(["rotated"])

    provider.revokeAllGrants()
    expect(await execute(whoami)).toMatchObject({ isError: true })
    await settled(machine, "Issues", "needsAuthorization")

    await signIn(machine, provider, id)
    await settled(machine, "Issues", "connected")
    expect(JSON.stringify((await result(whoami)).result)).toContain("grant-")

    const left = await machine.post(`/v1/mcps/${id}/oauth-disconnect`, {})
    expect(left).toMatchObject({ status: 200, body: { connectionState: "needsAuthorization" } })
  })

  it("keeps the renewed sign-in when several calls meet an expired one together", async () => {
    const provider = await fakeOAuthMcpServer(REAL_TIME)
    const machine = await startMachine()
    const { id } = shaped<Server>(
      (
        await machine.post("/v1/mcps", {
          name: "Issues",
          transport: "http",
          url: provider.url,
          authType: "oauth"
        })
      ).body
    )
    await signIn(machine, provider, id)
    await settled(machine, "Issues", "connected")
    const chat = await machine.newChat("Lead")
    const { result } = await machine.toolsOf(chat.id)

    provider.invalidateAccessTokens()
    const answers = await result(`async () => Promise.all(
      Array.from({ length: 8 }, () => machines.current.tools["${id}.whoami"]({}))
    )`)

    expect(answers.result).toHaveLength(8)
    expect(provider.refreshAttempts.map((attempt) => attempt.outcome)).toEqual(["rotated"])
  })

  it("refuses a sign-in answer nobody asked for", async () => {
    const machine = await startMachine()

    const stray = await fetch(`${machine.server.url}/v1/mcps/oauth/callback?code=a&state=b.c`)
    const empty = await fetch(`${machine.server.url}/v1/mcps/oauth/callback`)

    expect(stray.status).toBeGreaterThanOrEqual(400)
    expect(empty.status).toBe(400)
  })

  it("offers a plugin's skills next to Codevisor's own", async () => {
    const guide = skillFixture("oncall", "How to answer an alert", {
      "SKILL.md": {
        text: "---\nname: oncall\ndescription: How to answer an alert\n---\nStay calm.\n"
      },
      "notes/first.md": { text: "Look at the graph." }
    })
    const plugin = await startFakePlugin({
      tools: [{ name: "alerts", description: "Lists alerts", inputSchema: { type: "object" } }],
      skills: [guide.entry],
      freshSkills: { [guide.entry.uri]: guide.entry },
      resources: guide.resources
    })
    const machine = await startMachine()
    await machine.post("/v1/mcps", {
      name: "Grafana",
      transport: "http",
      url: plugin.url,
      authType: "none"
    })
    const { id } = await settled(machine, "Grafana", "connected")
    const chat = await machine.newChat("Lead")
    const { client, result } = await machine.toolsOf(chat.id)

    const read = async (args: object) =>
      JSON.stringify(await client.callTool({ name: "skills", arguments: { ...args } }))
    expect(await read({})).toContain("grafana:oncall")
    expect(await read({ name: "grafana:oncall" })).toContain("Stay calm.")
    expect(await read({ name: "grafana:oncall", file: "notes/first.md" })).toContain(
      "Look at the graph."
    )

    const called = await result(
      `async () => machines.current.tools["${id}.alerts"]({ open: true })`
    )
    expect(JSON.stringify(called.result)).toContain("open")
  })
})
