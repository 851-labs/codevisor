import { BotConversationPage, decode, SessionDetail, TranscriptPage } from "@codevisor/api"
import {
  createBot,
  decodeBot,
  endedTurns,
  setUpWith
} from "@codevisor/server/src/routes/bot-test-support.js"
import {
  archiveSessionViaWorkspace,
  jsonRequest,
  run,
  waitFor
} from "@codevisor/server/src/test-support.js"
import { describe, expect, it } from "vitest"

import {
  post,
  startChat,
  startWithTwoAccounts,
  switchToWork,
  type TwoAccounts
} from "./two-accounts.js"

const FAR_AWAY = "2099-01-01T00:00:00.000Z"

const stopAtLimit = (running: TwoAccounts, agentSessionId: string, resetsAt?: string) =>
  running.agents.emit(agentSessionId, {
    kind: "session.updated",
    subjectId: agentSessionId,
    payload: {
      initiatedBy: "user",
      turnId: "limited",
      turnState: "ended",
      stopReason: "end_turn",
      stopKind: "usageLimit",
      stopDetail: "You've hit your usage limit",
      ...(resetsAt === undefined ? {} : { resetsAt })
    }
  })

const transcript = async (running: TwoAccounts, chat: string) =>
  decode(TranscriptPage)(
    (await jsonRequest(running.server, `/v1/sessions/${chat}/transcript`)).body
  )

const pendingResume = async (running: TwoAccounts, chat: string) =>
  decode(SessionDetail)((await jsonRequest(running.server, `/v1/sessions/${chat}`)).body).autoResume

const declineResume = (running: TwoAccounts, chat: string) =>
  jsonRequest(running.server, `/v1/sessions/${chat}/auto-resume`, { method: "DELETE" })

const promptTexts = (running: TwoAccounts) =>
  running.agents.prompts.map(([, input]) => (typeof input === "string" ? input : input.text))

const resumePrompts = (running: TwoAccounts) =>
  promptTexts(running).filter((text) => text.includes('type="session.usage_limit_reset"'))

const startLimitedChat = async (text: string, resetsAt?: string) => {
  const running = await startWithTwoAccounts()
  const { id: chat } = await startChat(running)
  await post(running.server, `/v1/sessions/${chat}/prompt`, { text })
  await waitFor(async () =>
    (await transcript(running, chat)).items.some(
      (item) => item.role === "assistant" && !item.isGenerating
    )
  )
  await stopAtLimit(running, running.agents.prompts[0]![0], resetsAt)
  await waitFor(async () => (await pendingResume(running, chat)) !== undefined)
  return { running, chat }
}

describe("a chat stopped at a usage limit", () => {
  it("shows when it goes on until the user declines", async () => {
    const { running, chat } = await startLimitedChat("Fix the login form", FAR_AWAY)
    expect((await transcript(running, chat)).autoResume).toEqual({ resumesAt: FAR_AWAY })

    expect((await declineResume(running, chat)).status).toBe(204)

    expect((await transcript(running, chat)).autoResume).toBeUndefined()
    expect(await pendingResume(running, chat)).toBeUndefined()
  })

  it("goes on with the new account as soon as the user switches", async () => {
    const { running, chat } = await startLimitedChat("Refactor the login form")
    expect(await pendingResume(running, chat)).toEqual({})

    await switchToWork(running)

    await waitFor(() => resumePrompts(running).length === 1)
    expect(resumePrompts(running)[0]).toContain(
      "The user's last message, for reference:\nRefactor the login form"
    )
    expect((await run(running.services.db.getSessionSummary(chat))).harnessAccountId).toBe(
      running.work
    )
    await waitFor(async () => (await pendingResume(running, chat)) === undefined)
    const { items } = await transcript(running, chat)
    expect(items.filter((item) => item.origin === "event")).toHaveLength(1)
  })

  it("stays stopped when it was archived meanwhile", async () => {
    const { running, chat } = await startLimitedChat("Fix the login form", FAR_AWAY)
    await archiveSessionViaWorkspace(running.services, "recipes", chat)

    await switchToWork(running)

    await waitFor(async () => (await pendingResume(running, chat))?.state === "failed")
    expect(resumePrompts(running)).toEqual([])
  })
})

const startLimitedBot = async () => {
  const running = await setUpWith(startWithTwoAccounts)
  await running.addProject("api-project", "api")
  const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
  await post(running.server, `/v1/sessions/${bot.sessionId}/prompt`, { text: "Check the release" })
  await waitFor(() => endedTurns(running, bot.sessionId) === 1)
  await stopAtLimit(running, running.agents.prompts[0]![0], FAR_AWAY)
  await waitFor(async () => (await pendingResume(running, bot.sessionId)) !== undefined)
  return { running, bot: bot.id, chat: bot.sessionId }
}

type LimitedBot = Awaited<ReturnType<typeof startLimitedBot>>

const waiting = async ({ running, chat }: LimitedBot) =>
  (await run(running.services.db.listPromptQueue(chat))).length

const messageFrom = async (limited: LimitedBot, from: string) => {
  const { running, bot } = limited
  const before = await waiting(limited)
  await post(running.server, "/v1/sessions", {
    id: from,
    projectId: "api-project",
    harnessId: "codex",
    title: from
  })
  await post(running.server, `/v1/bots/${bot}/messages`, { text: from, sentByAgentId: from })
  await waitFor(async () => (await waiting(limited)) === before + 1)
}

const mentionOf = (from: string) =>
  expect.stringMatching(
    new RegExp(`^<codevisor-event type="thread.message"[^>]* agentId="${from}"`)
  )

describe("a bot stopped at a usage limit", () => {
  it("answers the messages it got meanwhile together, in order, once it goes on", async () => {
    const limited = await startLimitedBot()
    const { running } = limited
    await messageFrom(limited, "agent-a")
    await messageFrom(limited, "agent-b")
    expect(promptTexts(running)).toHaveLength(1)

    await switchToWork(running)

    await waitFor(() => promptTexts(running).length === 2)
    const released = promptTexts(running)[1]!
    const order = ['agentId="agent-a"', 'agentId="agent-b"', 'type="session.usage_limit_reset"']
    const places = order.map((part) => released.indexOf(part))
    expect(places).toEqual(places.toSorted((first, second) => first - second))
    expect(places[0]).toBeGreaterThan(0)
  })

  it("answers them right away when the user declines waiting", async () => {
    const limited = await startLimitedBot()
    await messageFrom(limited, "agent-a")

    expect((await declineResume(limited.running, limited.chat)).status).toBe(204)

    await waitFor(() => promptTexts(limited.running).length === 2)
    expect(promptTexts(limited.running)).toEqual(["Check the release", mentionOf("agent-a")])
  })

  it("lets the user's own message through after them, and posts no notice", async () => {
    const limited = await startLimitedBot()
    const { running, chat } = limited
    await messageFrom(limited, "agent-a")

    await post(running.server, `/v1/sessions/${chat}/prompt`, { text: "Are you there?" })

    await waitFor(() => promptTexts(running).length === 3)
    expect(promptTexts(running)).toEqual([
      "Check the release",
      mentionOf("agent-a"),
      expect.stringContaining("Are you there?")
    ])
    const page = await jsonRequest(running.server, `/v1/sessions/${chat}/conversation`)
    const senders = decode(BotConversationPage)(page.body).messages.map(({ sender }) => sender)
    expect(senders).not.toContain("notice")
  })
})
