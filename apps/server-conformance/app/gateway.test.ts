import { readFileSync } from "node:fs"
import { join } from "node:path"

import { makeSkillStore } from "@codevisor/skills"
import { describe, expect, it, vi } from "vitest"

import { parsed, shaped } from "./reading.js"
import { temporaryHome } from "./stand-in-server.js"
import { PATIENCE, startMachine, type Answer, type Gateway } from "./tool-machine.js"

const DETACH_AFTER_MS = 1_000
const ROOMY_MS = 4_000

interface Sent {
  readonly method: string
  readonly body?: string
  readonly headers?: Readonly<Record<string, string>>
}

const send = (target: string, token: string, { headers, ...sent }: Sent) =>
  fetch(target, { ...sent, headers: { authorization: `Bearer ${token}`, ...headers } })

describe("the tool gateway on the Blood server", () => {
  it("offers a chat's agent two tools and runs its code", async () => {
    const machine = await startMachine()
    const chat = await machine.newChat("Lead")
    const { client, result } = await machine.toolsOf(chat.id)

    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual(["execute", "skills"])
    expect(tools[0]?.description).toContain("Sandboxed TypeScript runtime")
    expect(tools[1]?.description).toContain("- codevisor-agents — ")

    const found = await result(`async () => {
      console.log("looking")
      const where = await context.current()
      const hits = await machines.current.tools.search({ query: "list agents" })
      const about = await machines.current.tools.describe.tool({ path: "agents.start" })
      return { where, paths: hits.items.map((hit) => hit.path), about: about.name }
    }`)
    expect(found.logs).toEqual(["[log] looking"])
    expect(found.result).toMatchObject({
      where: { agentId: chat.id, projectId: "tools-project" },
      about: "agents.start"
    })
    expect(shaped<{ paths: Array<string> }>(found.result).paths).toContain("agents.list")
  })

  it("lets an agent find the browser and computer tools by searching", async () => {
    const machine = await startMachine()
    const chat = await machine.newChat("Lead")
    const { result } = await machine.toolsOf(chat.id)

    const { result: found } = await result(`async () => {
      const { search, describe } = machines.current.tools
      const paths = async (query) => (await search({ query })).items.map((hit) => hit.path)
      const names = await Promise.all(["browser.js", "computer.js"].map((path) => describe.tool({ path })))
      return {
        browser: await paths("browser.js in-app browser open a page"),
        computer: await paths("computer.js click a button in an app"),
        names: names.map((tool) => tool.name)
      }
    }`)

    const { browser, computer, names } =
      shaped<Record<"browser" | "computer" | "names", Array<string>>>(found)
    expect(browser).toContain("browser.js")
    expect(computer).toContain("computer.js")
    expect(names).toEqual(["js", "js"])
  })

  it("records what the code did next to the tool call", async () => {
    const machine = await startMachine()
    const chat = await machine.newChat("Lead")
    const { result, execute } = await machine.toolsOf(chat.id)

    await result(`async () => { status("Counting"); return (await agents.list()).items.length }`)
    const failed = await execute(`async () => agents.status({ agentId: "nobody" })`)

    expect(failed).toMatchObject({ isError: true })
    expect(failed.content[0]?.text).toContain("Agent not found: nobody")
  })

  it("starts, asks, waits for and archives another agent", async () => {
    const machine = await startMachine()
    const chat = await machine.newChat("Lead")
    const { result } = await machine.toolsOf(chat.id)

    const { result: done } = await result(`async () => {
      const agent = await agents.start({ prompt: "say something", title: "Helper", checkout: "project", harness: "codex" })
      const waited = await agents.wait({ agentIds: [agent.agentId], until: ["idle"], timeoutMs: 5000 })
      const listed = await agents.list({ createdByAgentId: "${chat.id}" })
      const archived = await agents.archive({ agentId: agent.agentId })
      return { id: agent.agentId, waited, listed: listed.items.map((item) => item.agentId), archived }
    }`)

    const { id, waited, listed } = shaped<{ id: string; waited: unknown; listed: Array<string> }>(
      done
    )
    expect(waited).toMatchObject({ timedOut: false, items: [{ agentId: id, state: "idle" }] })
    expect(listed).toEqual([id])
  })

  it("explains bad calls to the agent", async () => {
    const machine = await startMachine()
    const chat = await machine.newChat("Lead")
    const { client, execute } = await machine.toolsOf(chat.id)

    const strange = await execute(`async () => agents.list({ colour: "red" })`)
    const missing = await execute(`async () => machines.current.tools["nothing.here"]({})`)
    const empty = shaped<Answer>(
      await client.callTool({ name: "execute", arguments: { code: "" } })
    )

    expect(strange.content[0]?.text).toContain("codevisor.agents.list does not accept `colour`")
    expect(missing.content[0]?.text).toContain("MCP server not found: nothing")
    expect(empty.content[0]?.text).toContain("Invalid arguments for tool execute")
    await expect(client.callTool({ name: "browse", arguments: {} })).rejects.toThrow("browse")
  })

  it("tells open chats about a skill added later", async () => {
    const skills = makeSkillStore({ dir: join(temporaryHome(), "skills") })
    const machine = await startMachine({ services: { skills } })
    const chat = await machine.newChat("Lead")
    const { client } = await machine.toolsOf(chat.id)
    const offered = async () =>
      (await client.listTools()).tools.find((tool) => tool.name === "skills")?.description
    expect(await offered()).not.toContain("- baking — ")

    const skill = { name: "baking", description: "How to bake bread", content: "Mix, wait, bake." }
    expect((await machine.post("/v1/skills", skill)).status).toBe(201)

    await vi.waitFor(async () => expect(await offered()).toContain("- baking — "), PATIENCE)
  })

  it("reads skills and says so in the chat", async () => {
    const machine = await startMachine()
    const chat = await machine.newChat("Lead")
    const { client } = await machine.toolsOf(chat.id)

    const list = shaped<Answer>(await client.callTool({ name: "skills", arguments: {} }))
    const guide = shaped<Answer>(
      await client.callTool({
        name: "skills",
        arguments: { name: "execute" }
      })
    )
    const unknown = shaped<Answer>(
      await client.callTool({
        name: "skills",
        arguments: { name: "nope" }
      })
    )

    expect(list.content[0]?.text).toContain("- execute — ")
    expect(guide.content[0]?.text).toContain("# execute")
    expect(unknown).toMatchObject({ isError: true })
  })

  it("keeps slow code running as a job and wakes the chat when it finishes", async () => {
    const machine = await startMachine()
    const lead = await machine.newChat("Lead")
    const slow = await machine.newChat("Slow helper")
    await machine.ask(slow.id, "prompt until cancelled")
    const { execute } = await machine.toolsOf(lead.id)

    const handed = await execute(
      `async () => agents.wait({ agentIds: ["${slow.id}"], until: ["idle"], timeoutMs: 300000 })`,
      { timeout_ms: ROOMY_MS }
    )
    const waitedShort = parsed<Record<string, unknown>>(handed.content[0]?.text ?? "{}")
    expect(waitedShort).toHaveProperty("result.timedOut", true)

    const again = await execute(
      `async () => {
        for (let turn = 0; turn < 40; turn += 1) {
          const seen = await agents.wait({ agentIds: ["${slow.id}"], until: ["idle"], timeoutMs: 250 })
          if (!seen.timedOut) return "helper is idle"
        }
      }`,
      { timeout_ms: DETACH_AFTER_MS }
    )
    const handle = parsed<{
      jobId: string
      outputPath: string
    }>(again.content[0]?.text ?? "{}")
    expect(handle).toMatchObject({ status: "running", jobId: expect.any(String) })
    expect(await machine.get(`/v1/sessions/${lead.id}/jobs`)).toMatchObject({
      jobs: [{ jobId: handle.jobId, state: "running" }]
    })

    await machine.post(`/v1/sessions/${slow.id}/cancel`, {})
    const event = await vi.waitFor(async () => {
      const found = (await machine.items(lead.id)).find((item) => item.origin === "event")
      expect(found).toBeDefined()
      return found!.text
    }, PATIENCE)

    expect(event).toContain(`type="execution.job_finished" jobId="${handle.jobId}"`)
    expect(event).toContain(`Result: "helper is idle"`)
    expect(readFileSync(handle.outputPath, "utf8")).toContain("[completed]")
  })

  it("stops a job that's cancelled", async () => {
    const machine = await startMachine()
    const lead = await machine.newChat("Lead")
    const slow = await machine.newChat("Slow helper")
    await machine.ask(slow.id, "prompt until cancelled")
    const { execute, result } = await machine.toolsOf(lead.id)
    const started = await execute(
      `async () => { while (true) await agents.wait({ agentIds: ["${slow.id}"], until: ["idle"], timeoutMs: 250 }) }`,
      { timeout_ms: DETACH_AFTER_MS }
    )
    const { jobId } = parsed<{ jobId: string }>(started.content[0]?.text ?? "{}")

    const { result: stopped } = await result(`async () => jobs.cancel({ jobId: "${jobId}" })`)

    expect(stopped).toMatchObject({ jobId, state: "cancelled" })
    await machine.post(`/v1/sessions/${slow.id}/cancel`, {})
  })

  it("refuses strangers", async () => {
    const machine = await startMachine()
    const address = `${machine.server.url}/mcp/gateway?gateway=unknown`
    const opened = await machine.post("/v1/mcp-gateways", { clientName: "Grok" })
    const { url, bearerToken } = shaped<Gateway>(opened.body)

    expect((await send(url, "wrong", { method: "GET" })).status).toBe(401)
    expect((await send(address, bearerToken, { method: "GET" })).status).toBe(404)
    expect((await send(url, bearerToken, { method: "GET" })).status).toBe(405)
    expect((await send(url, bearerToken, { method: "POST", body: "{" })).status).toBe(400)
    expect(
      (await send(url, bearerToken, { method: "GET", headers: { "mcp-session-id": "old" } })).status
    ).toBe(404)
  })
})
