import { randomUUID } from "node:crypto"

import { expect, it, vi } from "vitest"

import { done, endless, startedItem } from "../runner/codex-scripts.mjs"
import type { StandInChat } from "./stand-in-chats.js"
import { greeting, PATIENCE, startSandbox, turnsEnded } from "./stand-in-sandbox.js"

type Sandbox = Awaited<ReturnType<typeof startSandbox>>

const RECAP = "Earlier you said hello."
const busy = (more: object = {}) => ({
  ...greeting({ long: endless }),
  responses: {
    "turn/interrupt": { after: [done({ status: "interrupted" })] },
    "turn/steer": { result: { turnId: "turn-1" } },
    ...more
  }
})

const inputsOf = (sandbox: Pick<Sandbox, "logOf">, method = "turn/start"): ReadonlyArray<string> =>
  sandbox
    .logOf("codex")
    .filter((entry) => entry.method === method && entry.params.threadId !== "title-thread")
    .map(({ params }) => params.input.find((part: { type: string }) => part.type === "text")?.text)

const welcomed = greeting({ "": [done()] })

const running = (sandbox: Sandbox, chat: StandInChat) =>
  vi.waitFor(() => {
    if (!chat.events.some(({ payload }) => payload["toolCallId"] === "c1"))
      throw new Error(`The turn isn't running:\n${sandbox.machine.output()}`)
  }, PATIENCE)

const startLongTurn = async (sandbox: Sandbox): Promise<StandInChat> => {
  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "long")
  await running(sandbox, chat)
  return chat
}

const restarted = async (sandbox: Sandbox) => {
  const machine = await sandbox.start()
  await sandbox.cloud.waitForLine(sandbox.deviceId)
  return machine
}

const itemOf = (chat: StandInChat, text: string) => ({
  id: randomUUID(),
  sessionId: chat.id,
  text,
  createdAt: "now",
  updatedAt: "now"
})
const payloadsOf = (chat: StandInChat) => chat.events.map(({ payload }) => payload)
const settledIn = (chat: StandInChat) =>
  payloadsOf(chat).findIndex((payload) => payload["sessionUpdate"] === "steer_settled")

it("recovers a chat on an empty disk once and continues in its new session", async () => {
  const sandbox = await startSandbox({ codex: welcomed })
  const chat = sandbox.chats.newChat()
  chat.recovery = { start: chat.start, recap: RECAP }
  chat.hasHistory = true

  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat, 2)

  expect(inputsOf(sandbox)).toEqual([`${RECAP}\n\nhello`, "hello"])
})

it("declines a delivery that was meant for an earlier assignment", async () => {
  const sandbox = await startSandbox({ codex: greeting() })
  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  await sandbox.acknowledged(
    await sandbox.send(chat, {
      type: "prompt",
      promptId: randomUUID(),
      assignmentId: "earlier",
      text: "old"
    })
  )
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)

  expect(inputsOf(sandbox)).toEqual(["hello"])
})

it("uses a recap for a lost conversation after a restart", async () => {
  const sandbox = await startSandbox({
    codex: {
      ...welcomed,
      responses: {
        "thread/resume": {
          error: { code: -32600, message: "no rollout found for thread id thread-1" }
        }
      }
    }
  })
  const chat = sandbox.chats.newChat()
  chat.recovery = { start: chat.start, recap: RECAP }
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)

  await sandbox.machine.stop()
  await restarted(sandbox)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat, 2)

  expect(inputsOf(sandbox)).toEqual(["hello", `${RECAP}\n\nhello`])
})

it("settles a turn that a crash cut off, and loads the chat again for the next one", async () => {
  const sandbox = await startSandbox({ codex: busy() })
  const chat = await startLongTurn(sandbox)

  await sandbox.machine.stop("SIGKILL")
  const machine = await restarted(sandbox)
  await turnsEnded(chat)
  expect(payloadsOf(chat).at(-1), machine.output()).toMatchObject({
    stopReason: "end_turn",
    stopKind: "interrupted"
  })

  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat, 2)
  expect(inputsOf(sandbox)).toEqual(["long", "hello"])
  expect(
    sandbox.logOf("codex").filter(({ method }) => method === "thread/resume").length
  ).toBeGreaterThan(0)
})

it("goes on from what the cloud still has when the cloud lost some of a chat", async () => {
  const sandbox = await startSandbox({ codex: greeting({ again: [done()] }) })
  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)
  const known = chat.through
  chat.through = 0

  await sandbox.prompt(chat, "again")
  await turnsEnded(chat, 2)

  expect(chat.through).toBeGreaterThan(known)
  expect(sandbox.machine.output()).toContain("through 0; sending again from there")
  const seqs = chat.events.map(({ seq }) => seq)
  expect(seqs).toEqual([...new Set(seqs)])
})

it("stops a running turn when the cloud says so", async () => {
  const sandbox = await startSandbox({ codex: busy() })
  const chat = await startLongTurn(sandbox)

  await sandbox.acknowledged(await sandbox.send(chat, { type: "cancel", commandId: randomUUID() }))

  await turnsEnded(chat)
  expect(sandbox.logOf("codex").some(({ method }) => method === "turn/interrupt")).toBe(true)
})

it("passes the user's answer on to the agent that asked", async () => {
  const asks = {
    ask: "item/tool/requestUserInput",
    params: {
      threadId: "$thread",
      turnId: "$turn",
      itemId: "ask-1",
      questions: [
        {
          id: "color",
          header: "Color",
          question: "Which color?",
          options: [{ label: "Red", description: "" }]
        }
      ]
    }
  }
  const sandbox = await startSandbox({ codex: greeting({ ask: [asks, done()] }) })
  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "ask")
  const question = await vi.waitFor(() => {
    const asked = chat.events.find(({ payload }) => payload["questionId"] !== undefined)
    if (asked === undefined) throw new Error(`Nothing was asked:\n${JSON.stringify(chat.events)}`)
    return asked.payload
  }, PATIENCE)

  await sandbox.send(chat, {
    type: "answer",
    commandId: randomUUID(),
    questionId: question["questionId"],
    outcome: "answered",
    answers: { color: { answers: ["Red"] } }
  })

  await turnsEnded(chat)
  expect(
    sandbox.logOf("codex").findLast(({ result }) => result?.answers !== undefined)?.result.answers
  ).toEqual({ color: { answers: ["Red"] } })
})

it("hands a message to the running turn and journals the acceptance before the turn ends", async () => {
  const sandbox = await startSandbox({
    codex: busy({
      "turn/steer": {
        result: { turnId: "turn-1" },
        after: [startedItem({ type: "agentMessage", id: "message-2" }), done()]
      }
    })
  })
  const chat = await startLongTurn(sandbox)
  const item = itemOf(chat, "Use blue")
  chat.answers.set("prompt", () => ({ steer: { steerId: "lease", item } }))

  const answer = await sandbox.call("POST", `/v1/sessions/${chat.id}/prompt`, {
    text: item.text,
    delivery: "steer"
  })

  expect(answer).toMatchObject({
    status: 202,
    body: { accepted: true, delivered: "steered", queueItemId: item.id }
  })
  expect(inputsOf(sandbox, "turn/steer")).toEqual(["Use blue"])
  const events = await turnsEnded(chat)
  expect(settledIn(chat)).toBeGreaterThan(-1)
  expect(payloadsOf(chat)[settledIn(chat)]).toMatchObject({
    steerId: "lease",
    outcome: "absorbed",
    startsTurn: false
  })
  expect(settledIn(chat)).toBeLessThan(
    events.findLastIndex(
      ({ payload }) => payload["turnState"] === "ended" || payload["stopReason"] !== undefined
    )
  )
})

it("reports a declined message so the cloud can queue it", async () => {
  const sandbox = await startSandbox({
    codex: busy({ "turn/steer": { error: { code: -32000, message: "no active turn" } } })
  })
  const chat = await startLongTurn(sandbox)
  const item = itemOf(chat, "Use blue")
  chat.answers.set("queue", () => ({ steer: { steerId: "lease", item } }))

  const answer = await sandbox.call("POST", `/v1/sessions/${chat.id}/queue/${item.id}/send-now`)

  expect(answer).toMatchObject({ status: 200, body: { delivered: "queued", steerDeclined: true } })
  expect(payloadsOf(chat)[settledIn(chat)]).toMatchObject({ steerId: "lease", outcome: "dropped" })
})

it("tells the cloud which turn may take a message, and none when the chat is idle", async () => {
  const sandbox = await startSandbox({ codex: busy() })
  const chat = await startLongTurn(sandbox)
  chat.answers.set("queue", () => ({ accepted: true }))

  await sandbox.call("DELETE", `/v1/sessions/${chat.id}/queue/one?steerTurn=forged`)
  await sandbox.send(chat, { type: "cancel", commandId: randomUUID() })
  await turnsEnded(chat)
  await vi.waitFor(async () => {
    await sandbox.call("DELETE", `/v1/sessions/${chat.id}/queue/two`)
    expect(chat.asked.findLast(({ action }) => action === "queue")?.query ?? "").not.toContain(
      "steerTurn"
    )
  }, PATIENCE)

  const first = chat.asked.find(({ action }) => action === "queue")
  expect(first?.body).toMatchObject({ action: "delete", id: "one" })
  expect(first?.query).toMatch(/steerTurn=[0-9a-f-]{36}$/)
})
