import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished, vi } from "vitest"

import { parsed, shaped } from "./reading.js"
import { Refused } from "./stand-in-chats.js"
import { greeting, PATIENCE, startSandbox, toolsOf } from "./stand-in-sandbox.js"
import type { Answer } from "./tool-machine.js"
import { powershellCommands } from "./windows-exec.js"

const said = (answer: unknown): string => shaped<Answer>(answer).content[0]?.text ?? ""

const summaryOf = (id: string, projectId: string, more: object = {}) => ({
  id,
  projectId,
  title: "Fix the shop",
  harnessId: "codex",
  serverId: "sandbox",
  isArchived: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...more
})

const readyChat = async () => {
  const sandbox = await startSandbox({ codex: greeting() })
  const chat = sandbox.chats.newChat()
  const tools = await toolsOf(sandbox, chat)
  return { sandbox, chat, tools }
}

const packed = (files: Record<string, string>): Buffer => {
  const folder = mkdtempSync(join(tmpdir(), "cvs-skill-"))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
  return execFileSync("tar", ["-czf", "-", "-C", folder, "."])
}

it("starts, watches and archives sub-agents through the cloud", async () => {
  const { sandbox, chat, tools } = await readyChat()
  const child = randomUUID()
  let looks = 0
  chat.answers.set("agents", (body) => {
    if (body["action"] === "list")
      return [
        { agentId: child, title: "Helper", state: "idle", updatedAt: "2026-01-02T00:00:00.000Z" }
      ]
    if (body["action"] === "start")
      return { agentId: child, title: body["title"], state: "working" }
    if (body["agentId"] !== child) throw new Refused(404, "No such agent")
    if (body["action"] === "status")
      return {
        agentId: child,
        title: "Helper",
        state: looks++ === 0 ? "working" : "idle",
        lastReply: "Done"
      }
    return { agentId: child, status: "queued" }
  })

  const { tools: offered } = await tools.client.listTools()
  expect(offered.map(({ name }) => name)).toEqual([
    "execute",
    "skills",
    "agents_start",
    "agents_list",
    "agents_archive",
    "agents_message",
    "agents_status",
    "agents_wait"
  ])
  const call = (name: string, args: object) =>
    tools.client.callTool({ name, arguments: { ...args } })
  const started = await call("agents_start", { title: " Helper ", prompt: "Look around" })
  expect(JSON.parse(said(started))).toMatchObject({ agentId: child, title: "Helper" })
  expect(chat.asked.findLast(({ action }) => action === "agents")?.body).toEqual({
    action: "start",
    title: "Helper",
    prompt: "Look around",
    checkout: "shared"
  })
  expect(JSON.parse(said(await call("agents_wait", { agentId: child })))).toMatchObject({
    state: "idle",
    lastReply: "Done"
  })
  expect(await call("agents_status", { agentId: randomUUID() })).toMatchObject({
    isError: true,
    content: [{ text: "No such agent" }]
  })
  expect(said(await call("agents_start", { title: "x", prompt: "y", color: "red" }))).toContain(
    "color"
  )

  const { result } = await tools.result(`async () => ({
    listed: await agents.list(),
    status: await agents.status({ agentId: "${child}" }),
    sent: await agents.message({ agentId: "${child}", text: "More" }),
    waited: await agents.wait({ agentIds: ["${child}"] })
  })`)
  expect(result).toMatchObject({
    listed: { items: [{ agentId: child }] },
    status: { state: "idle" },
    sent: { status: "queued" },
    waited: { timedOut: false, items: [{ agentId: child, state: "idle" }] }
  })
  expect(sandbox.machine.output()).not.toContain("trap")
})

it("runs commands and tells the chat where it is", async () => {
  const { sandbox, chat, tools } = await readyChat()
  chat.answers.set("detail", () => ({
    session: summaryOf(chat.id, sandbox.project.id, { workspaceId: "workspace-1" })
  }))
  const { result } = await tools.result(`async () => {
    const here = await context.current()
    const ran = await machines.current.exec({ command: ${JSON.stringify(process.platform === "win32" ? powershellCommands.greeting : "echo hi; pwd")}, cwd: ${JSON.stringify(sandbox.folder)} })
    const task = await machines.current.exec({ command: "echo later", run_in_background: true })
    return { here, ran, task }
  }`)
  expect(result).toMatchObject({
    here: {
      agentId: chat.id,
      workspaceId: "workspace-1",
      projectId: sandbox.project.id,
      machine: { machineId: sandbox.deviceId, name: "Box" }
    },
    ran: { exitCode: 0, output: `hi\n${sandbox.folder}\n` }
  })
  const { taskId } = shaped<{ task: { taskId: string } }>(result).task
  const told = await vi.waitFor(() => {
    const prompt = chat.asked.find(({ action }) => action === "prompt")
    expect(prompt).toBeDefined()
    return prompt!
  }, PATIENCE)
  expect(told).toMatchObject({
    query: "?event=1",
    body: { messageId: `exec-${taskId}`, delivery: "queue" }
  })
  expect(told.body["text"]).toContain("later")

  const other = sandbox.chats.newChat()
  const elsewhere = await tools.execute(`async () => machines.current.taskStop("${other.id}")`)
  expect(said(elsewhere)).toContain("No such task on this machine")
})

it("keeps long runs as jobs and tells the chat when they finish", async () => {
  const { sandbox, chat, tools } = await readyChat()
  const signal = join(sandbox.folder, "carry-on")
  const waitsForSignal =
    process.platform === "win32"
      ? powershellCommands.waitFor(signal)
      : `until [ -e ${signal} ]; do sleep 0.1; done`
  const answer = await tools.execute(
    `async () => { await machines.current.exec({ command: ${JSON.stringify(waitsForSignal)} }); return "finished" }`,
    { timeout_ms: 1000 }
  )
  const { jobId } = parsed<{ jobId: string }>(said(answer))
  expect((await tools.result("async () => jobs.list()")).result).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ jobId, state: "running" })])
  })
  expect(said(await tools.execute(`async () => jobs.get({ jobId: "other" })`))).toContain(
    "Job not found: other"
  )
  writeFileSync(signal, "")
  await vi.waitFor(() => {
    expect(
      chat.asked.find(({ body }) => body["messageId"] === `job-${jobId}`)?.body["text"]
    ).toContain("finished")
  }, PATIENCE)
})

it("finds and uses the account's plugins", async () => {
  const { chat, tools } = await readyChat()
  const plugin = {
    id: randomUUID(),
    name: "Linear",
    catalogId: "linear",
    transport: "http",
    authType: "oauth",
    auth: "mcpOAuth",
    accounts: [],
    description: "Track issues",
    connectionState: "connected",
    tools: [{ name: "list_issues", description: "List issues", inputSchema: { type: "object" } }]
  }
  chat.answers.set("plugins", (body) => {
    if (body["action"] === "catalog") return [plugin]
    if (body["action"] === "describe") return plugin
    return { content: [{ type: "text", text: JSON.stringify(body["arguments"]) }] }
  })
  const { result } = await tools.result(`async () => {
    const found = await plugins.search({ query: "issues" })
    const path = "${plugin.id}.list_issues"
    return {
      found,
      listed: await plugins.list(),
      searched: (await machines.current.tools.search({ query: "list issues" })).items[0],
      tool: await machines.current.tools.describe.tool({ path }),
      own: (await machines.current.tools.describe.tool({ path: "agents.start" })).name,
      called: await machines.current.tools[path]({ team: "shop" })
    }
  }`)
  expect(result).toMatchObject({
    found: { items: [{ plugin: plugin.id, ready: true, tools: ["list_issues"] }] },
    listed: { items: [{ mcpId: plugin.id, toolCount: 1 }] },
    searched: { path: `${plugin.id}.list_issues`, serverName: "Linear" },
    tool: { name: "list_issues" },
    own: "agents.start",
    called: { team: "shop" }
  })
})

it("reads the skills saved in the account", async () => {
  const { sandbox, tools } = await readyChat()
  const archive = packed({
    "SKILL.md": "---\nname: deploying\ndescription: How to ship the shop\n---\n\nPress the button.",
    "references/steps.md": "One, two."
  })
  const hash = createHash("sha256").update(archive).digest("hex")
  const base = `/api/machine/sandboxes/${sandbox.project.sandboxId}/skills`
  sandbox.cloud.answers.push(({ path }) => {
    if (path === base) return { value: { skills: [{ name: "deploying", hash }] } }
    return path === `${base}/${hash}` ? { value: archive } : undefined
  })
  const read = async (args: object) =>
    said(await tools.client.callTool({ name: "skills", arguments: { ...args } }))
  expect(await read({})).toContain("deploying — How to ship the shop")
  expect(await read({ name: "deploying" })).toContain("Press the button.")
  expect(await read({ name: "deploying", file: "references/steps.md" })).toBe("One, two.")
  expect((await sandbox.get("/v1/skills")).body.skills).toMatchObject([
    { name: "deploying", description: "How to ship the shop" }
  ])
  expect((await sandbox.get("/v1/skills/deploying")).body.content).toContain(
    "description: How to ship the shop"
  )
  expect((await sandbox.get("/v1/composer-skills")).body.skills).toContainEqual({
    name: "deploying",
    description: "How to ship the shop",
    builtin: false
  })
})
