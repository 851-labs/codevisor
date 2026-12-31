import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"

import { usageLimitsObserved } from "@codevisor/agent-runtime"
import { makeUsageLimitsCache } from "@codevisor/server/src/infra/usage-limits-cache.js"
import {
  bodyId,
  jsonRequest,
  makeServices,
  startWithApp
} from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { expect, it, vi } from "vitest"

import { override } from "./reading.js"
import { temporaryHome } from "./stand-in-server.js"

const WAITING_STARTS_MS = 300
const MEASURED = "2026-10-18T00:00:00.000Z"

const openChat = async () => {
  const { services, agents } = await makeServices("server-a")
  const server = await startWithApp({ ...services, usageLimits: makeUsageLimitsCache() })
  const folder = join(temporaryHome(), "recipes")
  mkdirSync(folder)
  const post = (path: string, body?: object) =>
    jsonRequest(server, path, {
      method: "POST",
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  const projectId = bodyId(await post("/v1/projects", { folderPath: folder }))
  const newChat = async (more: object = {}) =>
    bodyId(await post("/v1/sessions", { projectId, harnessId: "codex", title: "Chat", ...more }))
  const chat = await newChat()
  const get = (path: string) => jsonRequest(server, `/v1/sessions/${chat}/${path}`)
  const [agent = ""] = agents.loadedAgentSessionIds()
  return { agents, server, folder, chat, agent, post, get, newChat }
}

it("stops one background task and reads what it printed", async () => {
  const { agents, chat, agent, post, get } = await openChat()
  const stopTask = vi.fn((_agent: string, task: string) => Effect.succeed(task === "bg-1"))
  override(agents, {
    stopTask,
    readTaskOutput: (_agent, task, count) =>
      Effect.succeed(task === "bg-1" ? [`last ${count} lines`] : undefined)
  })
  const stop = (task: string) => post(`/v1/sessions/${chat}/tasks/${task}/stop`)

  expect(await get("tasks/bg-1/output")).toEqual({
    status: 200,
    body: { lines: ["last 50 lines"] }
  })
  expect((await get("tasks/bg-2/output")).status).toBe(404)
  expect((await stop("bg-1")).status).toBe(204)
  expect((await stop("bg-2")).status).toBe(409)
  expect(stopTask.mock.calls).toEqual([
    [agent, "bg-1"],
    [agent, "bg-2"]
  ])
})

it("shows what fills a running agent's context, and nothing without an agent", async () => {
  const { agents, server, agent, get, newChat } = await openChat()
  const context = {
    categories: [{ name: "Messages", tokens: 1_200 }],
    maxTokens: 200_000,
    mcpTools: [],
    totalTokens: 1_200
  }
  override(agents, {
    readSessionContext: (id) => Effect.succeed(id === agent ? context : undefined)
  })
  const unstarted = await newChat({ deferAgentSession: true })

  expect(await get("context")).toEqual({ status: 200, body: context })
  expect(await jsonRequest(server, `/v1/sessions/${unstarted}/context`)).toEqual({
    status: 200,
    body: null
  })
})

it("asks for usage once and then follows what the agent reports", async () => {
  const { agents, folder, agent, get } = await openChat()
  const readHarnessUsageLimits = vi.fn((harnessId: string) =>
    Effect.succeed({
      fetchedAt: MEASURED,
      harnessId,
      plan: "pro",
      state: "available" as const,
      windows: [{ id: "primary", label: "Weekly limit", usedPercent: 10 }]
    })
  )
  override(agents, { readHarnessUsageLimits })
  expect(await get("usage-limits")).toMatchObject({
    status: 200,
    body: { harnessId: "codex", plan: "pro", windows: [{ usedPercent: 10 }] }
  })
  expect(readHarnessUsageLimits.mock.calls[0]).toEqual(expect.arrayContaining(["codex", folder]))

  const observed = {
    fetchedAt: "2026-10-18T00:01:00.000Z",
    harnessId: "codex",
    state: "available" as const,
    windows: [{ id: "primary", label: "Weekly limit", usedPercent: 27 }]
  }
  await agents.emit(agent, usageLimitsObserved(agent, observed, true))

  await vi.waitFor(async () => {
    expect(await get("usage-limits")).toMatchObject({
      status: 200,
      body: { plan: "pro", windows: [{ id: "primary", usedPercent: 27 }] }
    })
  })
  expect(readHarnessUsageLimits).toHaveBeenCalledOnce()
})

it("says why it can't show usage once the chat's folder is gone", async () => {
  const { folder, get } = await openChat()
  rmSync(folder, { recursive: true })

  expect(await get("usage-limits")).toMatchObject({
    status: 200,
    body: {
      state: "unavailable",
      windows: [],
      detail: "This session's workspace folder no longer exists."
    }
  })
})

it("ends a wait when the watched chat finishes or is deleted", async () => {
  const { agents, server, chat, post, newChat } = await openChat()
  await post(`/v1/sessions/${chat}/prompt`, { text: "slow prompt" })
  await vi.waitFor(() => expect(agents.prompts).toHaveLength(1))
  const doomed = await newChat({ deferAgentSession: true })

  const finish = post("/v1/sessions/wait", { ids: [chat] })
  const deletion = post("/v1/sessions/wait", { ids: [doomed], until: ["errored"] })
  await pause(WAITING_STARTS_MS)
  agents.releasePrompt()
  await jsonRequest(server, `/v1/sessions/${doomed}`, { method: "DELETE" })

  expect(await finish).toEqual({
    status: 200,
    body: { sessions: [{ id: chat, sidebarState: "unread" }], timedOut: false }
  })
  expect(await deletion).toEqual({ status: 200, body: { sessions: [], timedOut: false } })
})
