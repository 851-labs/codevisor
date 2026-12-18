import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PromptInput } from "@codevisor/agent-runtime"
import { DatabaseError } from "@codevisor/db"
import { Effect } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"

import { appendAndPublish } from "../server-context.js"
import { makeEventFanout } from "../server.js"
import {
  idleRouteState,
  listSubjectEvents,
  makeServices,
  run,
  settleOnFakeTimers,
  tempDirs
} from "../test-support.js"
import { drainPromptQueue, promptRunsSettled } from "./prompt-queue.js"

const locked = (operation: string) =>
  Effect.fail(new DatabaseError({ operation, message: "database is locked" }))

const idleChat = async () => {
  const { agents, services } = await makeServices("server-a")
  const folder = mkdtempSync(join(tmpdir(), "codevisor-prompt-queue-retry-"))
  tempDirs.push(folder)
  const project = await run(services.db.createProject({ folderPath: folder }))
  await run(
    services.db.createWorkspaceWithSession({
      workspace: { id: "ws-chat", projectId: project.id, name: "Chat", hasCustomName: false },
      session: { id: "chat", projectId: project.id, harnessId: "codex", title: "Chat" }
    })
  )
  const fanout = await run(makeEventFanout)
  const drain = () => drainPromptQueue(services, fanout, idleRouteState(), "server-a", "chat")
  const prompted = () =>
    agents.prompts.map(([, input]: readonly [string, string | PromptInput]) =>
      typeof input === "string" ? input : input.text
    )
  const queue = () => run(services.db.listPromptQueue("chat"))
  const sidebarState = async () => (await run(services.db.getSessionSummary("chat"))).sidebarState
  return { services, fanout, drain, prompted, queue, sidebarState }
}

describe("draining a chat's queue when the database fails", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("retries a drain whose claim failed and sends the prompt once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const { services, drain, prompted, queue } = await idleChat()
    await run(services.db.createPromptQueueItem("chat", "queued while busy"))
    const claim = services.db.claimPromptQueueItem
    vi.spyOn(services.db, "claimPromptQueueItem")
      .mockImplementationOnce(() => locked("claimPromptQueueItem"))
      .mockImplementation(claim)

    await settleOnFakeTimers(drain().then(() => promptRunsSettled(services.db)))

    expect(prompted()).toEqual(["queued while busy"])
    expect(await queue()).toEqual([])
  })

  it("takes a sent prompt off the queue without sending it again when finishing it failed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const { services, drain, prompted, queue } = await idleChat()
    await run(services.db.createPromptQueueItem("chat", "sent once"))
    const finish = services.db.finishPromptQueueItem
    vi.spyOn(services.db, "finishPromptQueueItem")
      .mockImplementationOnce(() => locked("finishPromptQueueItem"))
      .mockImplementation(finish)

    await settleOnFakeTimers(drain().then(() => promptRunsSettled(services.db)))

    expect(prompted()).toEqual(["sent once"])
    expect(await queue()).toEqual([])
  })

  it("tells the chat and keeps the prompt queued when every retry fails", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const { services, fanout, drain, prompted, queue, sidebarState } = await idleChat()
    await run(services.db.createPromptQueueItem("chat", "never sent"))
    const turn = { turnId: "turn-1", initiatedBy: "user" }
    await appendAndPublish(services.db, fanout, "session.updated", "chat", {
      ...turn,
      turnState: "started"
    })
    await appendAndPublish(services.db, fanout, "session.updated", "chat", {
      ...turn,
      turnState: "ended",
      stopReason: "end_turn"
    })
    expect(await sidebarState()).toBe("inProgress")
    vi.spyOn(services.db, "claimPromptQueueItem").mockImplementation(() =>
      locked("claimPromptQueueItem")
    )

    await settleOnFakeTimers(drain().then(() => promptRunsSettled(services.db)))

    expect(prompted()).toEqual([])
    expect((await queue()).map((item) => item.text)).toEqual(["never sent"])
    const errors = listSubjectEvents(services, "chat").filter(
      (event) => event.kind === "session.error"
    )
    expect(errors.map((event) => event.payload)).toEqual([
      {
        message:
          "Couldn't send the next queued message: database is locked. It's still in the queue.",
        serverId: "server-a"
      }
    ])
    expect(await sidebarState()).not.toBe("inProgress")
  })
  it("keeps retrying while the chat can't be told either, and sends the prompt once it can", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const { services, drain, prompted, queue } = await idleChat()
    await run(services.db.createPromptQueueItem("chat", "sent after the outage"))
    let failedClaims = 0
    let outage = true
    const claim = services.db.claimPromptQueueItem
    const writeTogether = services.db.writeTogether
    vi.spyOn(services.db, "claimPromptQueueItem").mockImplementation((...args) => {
      outage = failedClaims < 6
      if (!outage) return claim(...args)
      failedClaims += 1
      return locked("claimPromptQueueItem")
    })
    vi.spyOn(services.db, "writeTogether").mockImplementation((...args) =>
      outage ? locked("writeTogether") : writeTogether(...args)
    )

    await settleOnFakeTimers(drain().then(() => promptRunsSettled(services.db)))

    expect(prompted()).toEqual(["sent after the outage"])
    expect(await queue()).toEqual([])
    const errors = listSubjectEvents(services, "chat").filter(
      (event) => event.kind === "session.error"
    )
    expect(errors).toEqual([])
  })
  it("tells the chat once when another drain starts while one is retrying", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const { services, drain } = await idleChat()
    await run(services.db.createPromptQueueItem("chat", "never sent"))
    const firstClaim = Promise.withResolvers<void>()
    vi.spyOn(services.db, "claimPromptQueueItem").mockImplementation(() => {
      firstClaim.resolve()
      return locked("claimPromptQueueItem")
    })

    const first = drain()
    await firstClaim.promise
    await vi.advanceTimersByTimeAsync(100)
    await settleOnFakeTimers(Promise.all([first, drain()]))

    const errors = listSubjectEvents(services, "chat").filter(
      (event) => event.kind === "session.error"
    )
    expect(errors).toHaveLength(1)
  })
  it("keeps one server's retry from holding up another server's drain of the same chat", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const failing = await idleChat()
    await run(failing.services.db.createPromptQueueItem("chat", "stuck on the first server"))
    const firstClaim = Promise.withResolvers<void>()
    vi.spyOn(failing.services.db, "claimPromptQueueItem").mockImplementation(() => {
      firstClaim.resolve()
      return locked("claimPromptQueueItem")
    })
    const retrying = failing.drain()
    await firstClaim.promise
    const other = await idleChat()
    await run(other.services.db.createPromptQueueItem("chat", "sent by the second server"))

    await other.drain().then(() => promptRunsSettled(other.services.db))

    expect(other.prompted()).toEqual(["sent by the second server"])
    await settleOnFakeTimers(retrying)
  })
})
