import { randomUUID } from "node:crypto"
import { EOL } from "node:os"

import { expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { Refused } from "./stand-in-chats.js"
import { newApp } from "./stand-in-cloud.js"
import { cloudSummary, joinedLaptop } from "./stand-in-pair.js"
import { greeting, PATIENCE, startSandbox, toolsOf } from "./stand-in-sandbox.js"
import type { Answer } from "./tool-machine.js"

const said = (answer: unknown): string => shaped<Answer>(answer).content[0]?.text ?? ""

const pair = async () => {
  const sandbox = await startSandbox({ codex: greeting() })
  const chat = sandbox.chats.newChat()
  const laptop = await joinedLaptop(sandbox)
  sandbox.chats.project.set("navigation", () => [
    {
      ...cloudSummary(chat, sandbox.project.id, {
        labels: { area: "shop" },
        sidebarState: "inProgress"
      }),
      workspace: { name: "Shop", hasCustomName: false }
    }
  ])
  const parent = await laptop.newChat("Delegate")
  return { sandbox, chat, laptop, parent, tools: await laptop.toolsOf(parent.id) }
}

it("lets a paired machine follow and steer the sandbox's chats", async () => {
  const { sandbox, chat, parent, tools } = await pair()
  const child = randomUUID()
  const queued = {
    id: "queue-1",
    sessionId: chat.id,
    text: "Later",
    status: "queued",
    createdAt: "2026-01-01T00:00:00.000Z",
    position: 0
  }
  chat.answers.set("agent", () => ({
    agentId: chat.id,
    title: "Fix the shop",
    state: "idle",
    lastReply: "Done"
  }))
  chat.answers.set("agents", (body) => ({ agentId: child, title: body["title"], state: "working" }))
  chat.answers.set("prompt", () => ({ sessionId: chat.id, status: "queued" }))
  chat.answers.set("queue", (body) => {
    if (body["action"] === undefined) return [queued]
    if (body["action"] === "delete") return null
    throw new Refused(409, "Already sent")
  })
  const { result } = await tools.result(`async () => {
    const at = { machine: "Box" }
    const agentId = "${chat.id}"
    return {
      all: await agents.list(at),
      labelled: (await agents.list({ ...at, label: "area=other" })).items.length,
      status: await agents.status({ ...at, agentId }),
      waited: await agents.wait({ ...at, agentIds: [agentId] }),
      started: await agents.start({ ...at, prompt: "Look around", harness: "codex" }),
      sent: await agents.message({ ...at, agentId, text: "Hurry" }),
      queue: await agents.debug.queue({ ...at, agentId }),
      deleted: await agents.debug.queue_delete({ ...at, agentId, queueId: "queue-1" }),
      ran: (await (await machines.get("Box")).exec({ command: "echo 'from the box'" })).output
    }
  }`)
  expect(result).toMatchObject({
    all: { items: [{ agentId: chat.id, state: "working", labels: { area: "shop" } }] },
    labelled: 0,
    status: { lastReply: "Done" },
    waited: { timedOut: false },
    started: { agentId: child, title: "Look around" },
    sent: { agentId: chat.id, status: "queued" },
    queue: { items: [{ queueId: "queue-1", agentId: chat.id }] },
    deleted: { ok: true },
    ran: `from the box${EOL}`
  })
  expect(chat.asked.find(({ action }) => action === "prompt")?.body).toEqual({
    text: "Hurry",
    sentByAgentId: parent.id,
    sentByAgentMachineId: "machine-laptop"
  })
  const refused = await tools.execute(
    `async () => agents.debug.queue_send_now({ machine: "Box", agentId: "${chat.id}", queueId: "queue-1" })`
  )
  expect(said(refused)).toContain("Already sent")
  expect(sandbox.machine.output()).not.toContain("trap")
})

it("searches and reads the sandbox's transcripts", async () => {
  const { chat, tools } = await pair()
  const at = "2026-01-01T00:00:00.000Z"
  chat.answers.set("transcript", () => ({
    items: [
      {
        id: "item-1",
        sessionId: chat.id,
        sequence: 1,
        role: "user",
        text: "Please fix the till",
        createdAt: at,
        hasDetails: false
      },
      {
        id: "item-2",
        sessionId: chat.id,
        sequence: 2,
        role: "assistant",
        text: "",
        createdAt: at,
        hasDetails: true
      }
    ],
    hasMore: false
  }))
  chat.answers.set("transcript/item-2/details", () => ({
    entries: [
      {
        key: "tool:1",
        position: 1,
        payload: {
          sessionUpdate: "tool_call",
          title: "Shell",
          kind: "execute",
          status: "completed",
          rawInput: { command: "ls" },
          rawOutput: "till.ts"
        }
      },
      {
        key: "text:1",
        position: 2,
        payload: {
          sessionUpdate: "agent_message_patch",
          text: "Fixed",
          totalLength: 13,
          detailResource: {
            itemId: "item-2",
            entryKey: "text:1",
            fields: [{ name: "text", encoding: "text", sizeBytes: 26, pageCount: 1 }]
          }
        }
      }
    ]
  }))
  chat.answers.set("transcript/item-2/body", (_, query) => {
    const position = Number(query.get("position"))
    return position === 0 ? { text: "Fixed th", nextPosition: 1 } : { text: "e till" }
  })
  const { result } = await tools.result(`async () => {
    const ask = { machine: "Box", agentId: "${chat.id}" }
    return {
      hits: await agents.debug.search({ ...ask, query: "the till" }),
      tool: await agents.debug.item({ ...ask, itemId: "item-2:tool:1" }),
      text: await agents.debug.item({ ...ask, itemId: "item-2:text:1" }),
      page: await agents.debug.transcript({ ...ask, limit: 2 }),
      totals: await agents.debug.branch_diff(ask)
    }
  }`)
  expect(result).toMatchObject({
    hits: {
      items: [
        { itemId: "item-2:text:1", snippet: "Fixed the till" },
        { itemId: "item-1", snippet: "Please fix the till" }
      ]
    },
    tool: { tool: "Shell", status: "completed", output: "till.ts" },
    text: { text: "Fixed the till" },
    page: { items: [{ itemId: "item-1", agentId: chat.id }, { itemId: "item-2" }] }
  })
})

it("uses the other machines from a sandbox chat and hears back from their commands", async () => {
  const { sandbox, laptop } = await pair()
  const chat = sandbox.chats.newChat()
  const tools = await toolsOf(sandbox, chat)
  const { result } = await tools.result(`async () => ({
    names: (await machines.list()).items.map(({ name, isCurrent, online }) => [name, isCurrent, online]),
    projects: (await projects.list({ machine: "Laptop" })).items.map(({ projectId }) => projectId),
    task: await (await machines.get("Laptop")).exec({ command: "echo 'done there'", run_in_background: true })
  })`)
  expect(result).toMatchObject({
    names: [
      ["Box", true, true],
      ["Laptop", false, true]
    ],
    projects: ["laptop-project"]
  })
  const { taskId } = shaped<{ task: { taskId: string } }>(result).task
  await vi.waitFor(() => {
    const told = chat.asked.find(({ body }) => body["messageId"] === `exec-${taskId}`)
    expect(told?.body["text"]).toContain('machine="Laptop"')
    expect(told?.body["text"]).toContain("done there")
  }, PATIENCE)
  expect(laptop.folder).not.toBe("")
})

it("gives an agent on the other side no more rights than the one that starts it", async () => {
  const { sandbox, chat, laptop } = await pair()
  const order = `title: "Look", prompt: "Look around"`
  const limited = { configSelections: { mode: "read-only" } }
  const child = randomUUID()
  chat.answers.set("agents", (body) => ({ agentId: child, title: body["title"], state: "working" }))

  const onLaptop = await laptop.newChat("Careful", limited)
  const fromLaptop = await laptop.toolsOf(onLaptop.id)
  await fromLaptop.result(
    `async () => agents.start({ machine: "Box", harness: "claude-code", ${order} })`
  )
  expect(chat.asked.find(({ action }) => action === "agents")?.body).toMatchObject({
    harness: "claude-code",
    mode: "access:ask"
  })

  const fromSandbox = await toolsOf(sandbox, sandbox.chats.newChat(limited))
  const { result } = await fromSandbox.result(
    `async () => agents.start({ machine: "Laptop", harness: "codex", checkout: "none", ${order} })`
  )
  const { agentId } = shaped<{ agentId: string }>(result)
  expect(await laptop.get(`/v1/sessions/${agentId}`)).toMatchObject({ session: limited })

  const throughLaptop = await fromSandbox.execute(
    `async () => agents.start({ machine: "Laptop", sandbox: "Small", harness: "codex", ${order} })`
  )
  expect(JSON.stringify(throughLaptop)).toContain("Your permission mode can't be passed on")
})

it("answers nobody but a paired machine that says who it is", async () => {
  const sandbox = await startSandbox({ codex: greeting() })
  const ask = async (app: ReturnType<typeof newApp>, machineId: string) => {
    const channel = sandbox.cloud.open(app, sandbox.deviceId, "gateway", {})
    const call = {
      path: "codevisor.projects.list",
      args: {},
      origin: { machineId, machineName: "Stranger" }
    }
    channel.send({ kind: "chunk", data: JSON.stringify(call) })
    channel.send({ kind: "end" })
    const end = await vi.waitFor(
      () => channel.values.find(({ kind }) => kind === "end") ?? expect.fail("no answer"),
      PATIENCE
    )
    const body = channel.values
      .flatMap(({ kind, data }) => (kind === "chunk" ? [data] : []))
      .join("")
    return [end["status"], JSON.parse(body).error.message]
  }
  expect(await ask(newApp(), "machine-1")).toEqual([
    403,
    "Only a paired machine can call this sandbox"
  ])
  expect(await ask(newApp({ kind: "machine" }), "machine-1")).toEqual([
    403,
    "Only a paired machine can call this sandbox"
  ])
})
