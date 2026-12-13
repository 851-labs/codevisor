import { describe, expect, it, onTestFinished } from "vitest"

import { makeDatabase } from "./index.js"
import { run } from "./test-support.js"

const fixture = async () => {
  const db = await run(makeDatabase({ filename: ":memory:", serverId: "local" }))
  onTestFinished(() => run(db.close))
  const project = await run(db.createProject({ folderPath: "/tmp/session-turns" }))
  const chat = async () =>
    (await run(db.createSession({ projectId: project.id, harnessId: "codex" }))).id
  const session = await chat()
  const turn = (sessionId: string, payload: Record<string, unknown>) =>
    run(db.appendEvent("session.updated", sessionId, payload))
  return {
    db,
    chat,
    session,
    live: (sessionId = session) => run(db.hasLiveTurn(sessionId)),
    queue: async (text: string, sessionId = session) =>
      (await run(db.createPromptQueueItem(sessionId, text))).id,
    claim: async (sessionId = session) => (await run(db.claimPromptQueueItem(sessionId)))!.id,
    start: (turnId: string, sessionId = session) =>
      turn(sessionId, { turnId, turnState: "started" }),
    end: (payload: Record<string, unknown>, sessionId = session) =>
      turn(sessionId, { turnState: "ended", stopReason: "end_turn", ...payload })
  }
}

describe("a chat's live turn", () => {
  it("is live from a claimed prompt until it finishes, and through any turn it ran", async () => {
    const { db, session, live, queue, claim, start, end } = await fixture()
    const prompt = await queue("first")
    expect(await live()).toBe(false)

    expect(await claim()).toBe(prompt)
    expect(await live()).toBe(true)
    await start("turn-1")
    await end({ turnId: "turn-1" })
    expect(await live()).toBe(true)

    expect(await run(db.finishPromptQueueItem(session, prompt, { delivered: true }))).toBe(true)
    expect(await live()).toBe(false)
    expect(await run(db.listPromptQueue(session))).toEqual([])
  })

  it("leaves a prompt claimed after a turn started to that prompt's own end", async () => {
    const { db, session, live, queue, claim, start, end } = await fixture()
    await queue("next")
    const next = await claim()
    await start("turn-1")
    await end({ turnId: "turn-1" })

    expect(await live()).toBe(true)
    expect(await run(db.completeEndedPrompt(session, "another-prompt"))).toBe(false)
    expect(await run(db.completeEndedPrompt(session, next))).toBe(true)
    expect(await live()).toBe(false)
  })

  it("ignores the end of an earlier turn or of a prompt that is no longer running", async () => {
    const { session, live, queue, claim, start, end } = await fixture()
    await start("turn-2")
    await end({ turnId: "turn-1" })
    expect(await live()).toBe(true)

    await queue("next")
    const running = await claim()
    await end({ queueItemId: "an-earlier-prompt" })
    expect(await live()).toBe(true)
    await end({ queueItemId: running })
    expect(await live(session)).toBe(true)
  })

  it("ends on an error, and on a turn end that names no turn", async () => {
    const { db, session, live, start, end } = await fixture()
    await start("turn-1")
    await run(db.appendEvent("session.error", session, { message: "boom" }))
    expect(await live()).toBe(false)

    await start("turn-2")
    await end({})
    expect(await live()).toBe(false)
  })

  it("lists live chats in the order their prompts were claimed, then turns without a prompt", async () => {
    const { db, chat, queue, claim, start } = await fixture()
    const [first, second, third] = [await chat(), await chat(), await chat()]
    await start("native", third)
    await queue("b", second)
    await claim(second)
    await queue("a", first)
    await claim(first)

    expect(await run(db.listLiveTurnSessions)).toEqual([second, first, third])
  })

  it("forgets turns and claims an earlier server left behind, keeping their prompts for recovery", async () => {
    const { db, session, live, queue, claim, start } = await fixture()
    const prompt = await queue("interrupted")
    await claim()
    await start("turn-1")

    await run(db.forgetEarlierServerTurns)

    expect(await live()).toBe(false)
    expect(await run(db.listLiveTurnSessions)).toEqual([])
    expect(await run(db.listProcessingPromptQueue(session))).toMatchObject([{ id: prompt }])
    expect(await run(db.completeEndedPrompt(session, prompt))).toBe(false)
  })

  it("forgets one chat's turn on its own", async () => {
    const { db, session, live, start } = await fixture()
    await start("turn-1")
    await run(db.forgetSessionTurn(session.toUpperCase()))
    expect(await live()).toBe(false)
  })
})

const saveContext = async (
  db: Awaited<ReturnType<typeof fixture>>["db"],
  sessionId: string,
  viewId: string
) =>
  run(
    db.savePluginAppContext({
      sessionId,
      viewId,
      plugin: "Zillow",
      tool: "zillow_property_search",
      context: { viewId }
    })
  )

describe("app contexts delivered with a prompt", () => {
  it("are cleared once the prompt that carried them is delivered", async () => {
    const { db, session, queue, claim } = await fixture()
    await saveContext(db, session, "view-1")
    await queue("look at this")
    const prompt = await claim()
    await run(db.recordPromptAppContexts(session, prompt, [{ viewId: "view-1", revision: 1 }]))

    await run(db.finishPromptQueueItem(session, prompt, { delivered: true }))

    expect(await run(db.listPluginAppContexts(session))).toEqual([])
  })

  it("stay when the prompt failed before its turn ran, or a newer revision arrived", async () => {
    const { db, session, queue, claim } = await fixture()
    await saveContext(db, session, "view-1")
    await queue("look at this")
    const failed = await claim()
    await run(db.recordPromptAppContexts(session, failed, [{ viewId: "view-1", revision: 1 }]))
    expect(await run(db.completeEndedPrompt(session, failed))).toBe(true)
    expect(await run(db.listPluginAppContexts(session))).toHaveLength(1)

    await queue("again")
    const delivered = await claim()
    await run(db.recordPromptAppContexts(session, delivered, [{ viewId: "view-1", revision: 1 }]))
    await saveContext(db, session, "view-2")
    await run(
      db.savePluginAppContext({
        sessionId: session,
        viewId: "view-1",
        plugin: "Zillow",
        tool: "zillow_property_search",
        context: { changed: true }
      })
    )
    expect(await run(db.finishPromptQueueItem(session, delivered, { delivered: true }))).toBe(true)
    expect((await run(db.listPluginAppContexts(session))).map((context) => context.viewId)).toEqual(
      ["view-1", "view-2"]
    )
    expect(await run(db.finishPromptQueueItem(session, delivered, { delivered: true }))).toBe(false)
  })

  it("record nothing when a prompt carried none", async () => {
    const { db, session, queue, claim } = await fixture()
    await saveContext(db, session, "view-1")
    await queue("plain")
    const prompt = await claim()
    await run(db.recordPromptAppContexts(session, prompt, []))
    await run(db.finishPromptQueueItem(session, prompt, { delivered: true }))
    expect(await run(db.listPluginAppContexts(session))).toHaveLength(1)
  })
})
