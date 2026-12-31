import { randomUUID } from "node:crypto"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { AttachmentRef } from "@codevisor/api"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { makeEventFanout } from "../server.js"
import {
  idleRouteState,
  makeServices,
  markTurnEnded,
  markTurnLive,
  run,
  tempDirs,
  waitFor
} from "../test-support.js"
import { drainPromptQueue } from "./prompt-queue.js"

const liveTurn = async (sessionId: string) => {
  const { agents, services } = await makeServices("server-a")
  const folder = mkdtempSync(join(tmpdir(), "codevisor-prompt-steer-"))
  tempDirs.push(folder)
  const project = await run(services.db.createProject({ folderPath: folder }))
  await run(
    services.db.createWorkspaceWithSession({
      workspace: { id: "ws", projectId: project.id, name: "Chat", hasCustomName: false },
      session: { id: sessionId, projectId: project.id, harnessId: "codex", title: "Chat" }
    })
  )
  const state = idleRouteState()
  markTurnLive(services, sessionId)
  const fanout = await run(makeEventFanout)
  const drain = () => drainPromptQueue(services, fanout, state, "server-a", sessionId)
  const queueEvent = (text: string, attachments?: ReadonlyArray<AttachmentRef>) =>
    run(
      services.db.createPromptQueueItem(
        sessionId,
        text,
        attachments,
        undefined,
        undefined,
        "system"
      )
    )
  const picture = async (name: string): Promise<AttachmentRef> => {
    const stored = await services.attachments.put(Buffer.from(name))
    const { id, mimeType, sizeBytes } = await run(
      services.db.createDiskFile({
        id: randomUUID(),
        name,
        mimeType: "image/png",
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        kind: "image",
        createdAt: new Date().toISOString()
      })
    )
    return { fileId: id, name, mimeType, sizeBytes, kind: "image" }
  }
  const queued = async () =>
    (await run(services.db.listPromptQueue(sessionId))).map((item) => item.text)
  return { agents, services, project, state, drain, queueEvent, picture, queued }
}

const liveBotTurn = async () => {
  const turn = await liveTurn("chat-bot")
  await run(
    turn.services.db.createBot({
      id: "bot-1",
      name: "Bot",
      symbolName: "sparkles",
      mascot: { color: "mint", hat: "none", eyewear: "none" },
      slug: "bot",
      projectId: turn.project.id,
      sessionId: "chat-bot",
      workspaceId: "ws",
      projects: []
    })
  )
  return turn
}

const acceptSteers = (agents: Awaited<ReturnType<typeof liveTurn>>["agents"]) => {
  const steered: Array<unknown> = []
  vi.spyOn(agents, "steer").mockImplementation((_sessionId, input) =>
    Effect.sync(() => {
      steered.push(input)
      return true
    })
  )
  return steered
}

describe("steering a bot's running turn", () => {
  it("steers every queued prompt into the running turn in order", async () => {
    const { agents, services, drain } = await liveBotTurn()
    await run(services.db.createPromptQueueItem("chat-bot", "first event"))
    await run(services.db.createPromptQueueItem("chat-bot", "second event"))
    const steered = acceptSteers(agents)

    await drain()

    expect(steered).toEqual(["first event", "second event"])
    expect(await run(services.db.listPromptQueue("chat-bot"))).toEqual([])
  })

  it("runs a prompt the harness declined once the turn it raced has ended", async () => {
    const { agents, services, drain } = await liveBotTurn()
    await run(services.db.createPromptQueueItem("chat-bot", "also this"))
    vi.spyOn(agents, "steer").mockImplementation(() =>
      Effect.sync(() => {
        markTurnEnded(services, "chat-bot")
        return false
      })
    )

    await drain()

    await waitFor(() =>
      agents.prompts.some(([, input]) => JSON.stringify(input).includes("also this"))
    )
  })

  it("keeps a prompt queued while the turn runs when steering fails", async () => {
    const { agents, services, drain } = await liveBotTurn()
    await run(services.db.createPromptQueueItem("chat-bot", "also this"))
    vi.spyOn(agents, "steer").mockImplementation(() =>
      Effect.fail(new AgentRuntimeError({ message: "turn already over", operation: "steer" }))
    )

    await Promise.all([drain(), drain()])

    expect(agents.prompts).toEqual([])
    expect(await run(services.db.listPromptQueue("chat-bot"))).toMatchObject([
      { text: "also this" }
    ])
  })
})

describe("events for a working coding agent", () => {
  it("go into the running turn, ahead of what the user queued for after it", async () => {
    const { agents, services, drain, queueEvent, queued } = await liveTurn("chat")
    await run(services.db.createPromptQueueItem("chat", "next task"))
    await queueEvent("first event")
    await queueEvent("second event")
    const steered = acceptSteers(agents)

    await drain()

    expect(steered).toEqual(["first event\n\nsecond event"])
    expect(await queued()).toEqual(["next task"])
  })

  it("arrive as one message, however many piled up", async () => {
    const { agents, services, drain, queueEvent } = await liveTurn("chat")
    const events = Array.from({ length: 300 }, (_, index) => `event ${index}`)
    for (const event of events) await queueEvent(event)
    const steered = acceptSteers(agents)

    await drain()

    expect(steered).toEqual([events.join("\n\n")])
    expect(await run(services.db.listPromptQueue("chat"))).toEqual([])
  })

  it("keep the pictures that came with each of them", async () => {
    const { agents, drain, queueEvent, picture } = await liveTurn("chat")
    await queueEvent("first event", [await picture("one.png")])
    await queueEvent("second event", [await picture("two.png")])
    const steered = acceptSteers(agents)

    await drain()

    expect(steered).toMatchObject([
      {
        text: "first event\n\nsecond event",
        attachments: [{ name: "one.png" }, { name: "two.png" }]
      }
    ])
  })

  it("all reach a harness that reads them at its next step", async () => {
    const { agents, services, drain, queueEvent } = await liveTurn("chat")
    const load = agents.loadAgentSession.bind(agents)
    vi.spyOn(agents, "loadAgentSession").mockImplementation((...args) =>
      Effect.map(load(...args), (metadata) => ({ ...metadata, steersAtNextStep: true }))
    )
    await queueEvent("first event")
    await queueEvent("second event")
    const steered = acceptSteers(agents)

    await drain()

    expect(steered).toEqual(["first event\n\nsecond event"])
    expect(await run(services.db.listVisiblePromptQueue("chat"))).toMatchObject([
      { text: "first event\n\nsecond event", steered: true }
    ])
  })
})

describe("events while a question waits for the user", () => {
  it.each([
    { agent: "a bot", start: liveBotTurn, sessionId: "chat-bot" },
    { agent: "a coding agent", start: () => liveTurn("chat"), sessionId: "chat" }
  ])("never answer it for $agent", async ({ start, sessionId }) => {
    const { agents, services, drain, queueEvent, queued } = await start()
    await run(
      services.db.appendEvent("session.output", sessionId, {
        sessionUpdate: "question",
        questionId: "q",
        questions: [{ id: "db", question: "Which database?", options: [], allowsOther: true }]
      })
    )
    await queueEvent("child finished")
    const steered = acceptSteers(agents)
    const reply = vi.spyOn(agents, "replyToQuestion")

    await drain()

    expect(reply).not.toHaveBeenCalled()
    expect(steered).toEqual([])
    expect(await queued()).toEqual(["child finished"])
    expect((await run(services.db.getSessionPendingQuestion(sessionId)))?.questionId).toBe("q")
  })
})
