import { randomUUID } from "node:crypto"

import { expect, it } from "vitest"

import { done } from "../runner/codex-scripts.mjs"
import { type Json } from "./reading.js"
import { type StandInChat } from "./stand-in-chats.js"
import { greeting, startSandbox, turnsEnded } from "./stand-in-sandbox.js"

type Sandbox = Awaited<ReturnType<typeof startSandbox>>

const goal = {
  objective: "Ship",
  status: "paused",
  tokenBudget: 500,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: 5,
  updatedAt: 5
}
const settable = (more: object = {}) => ({
  ...greeting({ "": [done()] }),
  responses: {
    "thread/goal/set": { result: { goal } },
    "thread/fork": { result: { thread: { id: "thread-forked" }, model: "gpt-a" } },
    ...more
  }
})

const asksOf = (sandbox: Pick<Sandbox, "logOf">, method: string): ReadonlyArray<Json> =>
  sandbox
    .logOf("codex")
    .flatMap((entry) =>
      entry.method === method && entry.params.threadId !== "title-thread" ? [entry.params] : []
    )

const restarted = async (sandbox: Sandbox): Promise<string> => {
  await sandbox.machine.stop()
  const { url } = await sandbox.start()
  await sandbox.cloud.waitForLine(sandbox.deviceId)
  return url
}

const greeted = async (sandbox: Sandbox, more: object = {}): Promise<StandInChat> => {
  const chat = sandbox.chats.newChat(more)
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)
  return chat
}

it("opens a chat with its saved model, mode and goal, and keeps later edits across a restart", async () => {
  const sandbox = await startSandbox({ codex: settable() })
  const chat = sandbox.chats.newChat({ configSelections: { model: "gpt-b" } })
  chat.modeId = "plan"
  chat.goal = { ...goal, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)
  expect(asksOf(sandbox, "turn/start")[0]).toMatchObject({
    model: "gpt-b",
    collaborationMode: { mode: "plan" }
  })
  expect(asksOf(sandbox, "thread/goal/set")[0]).toMatchObject({
    objective: "Ship",
    status: "paused",
    tokenBudget: 500
  })

  const mode = await sandbox.call("POST", `/v1/sessions/${chat.id}/mode`, { modeId: "agent" })
  expect(mode).toMatchObject({ status: 202, body: { modeId: "agent" } })
  const config = await sandbox.call("POST", `/v1/sessions/${chat.id}/config`, {
    configId: "model",
    value: "gpt-a"
  })
  expect(config).toMatchObject({ status: 200, body: { configId: "model" } })
  expect(config.body.configOptions.find(({ id }: { id: string }) => id === "model")).toMatchObject({
    currentValue: "gpt-a"
  })

  await restarted(sandbox)
  await sandbox.prompt(chat, "again")
  await turnsEnded(chat, 2)
  const [, later] = asksOf(sandbox, "turn/start")
  expect(later).toMatchObject({ model: "gpt-a" })
  expect(later.collaborationMode?.mode ?? "default").toBe("default")
})

it("sets a goal once for one action, clears it, and never brings a stale copy back", async () => {
  const sandbox = await startSandbox({ codex: settable() })
  const chat = await greeted(sandbox)
  const edit = { objective: "Ship", clientActionId: "edit" }

  const first = await sandbox.call("POST", `/v1/sessions/${chat.id}/goal`, edit)
  const again = await sandbox.call("POST", `/v1/sessions/${chat.id}/goal`, edit)
  expect(first).toMatchObject({ status: 202, body: { objective: "Ship", status: "paused" } })
  expect(again).toMatchObject({ status: 202, body: first.body })
  expect(asksOf(sandbox, "thread/goal/set")).toHaveLength(1)

  chat.goal = first.body
  expect(await sandbox.call("DELETE", `/v1/sessions/${chat.id}/goal`)).toMatchObject({
    status: 204
  })
  expect(asksOf(sandbox, "thread/goal/clear")).toHaveLength(1)

  await restarted(sandbox)
  await sandbox.prompt(chat, "again")
  await turnsEnded(chat, 2)
  expect(asksOf(sandbox, "thread/goal/set")).toHaveLength(1)
})

it("answers what an agent refuses, and a chat that isn't here", async () => {
  const sandbox = await startSandbox({
    codex: settable({ "thread/goal/set": { error: { code: -32602, message: "Goals are off" } } })
  })
  const chat = await greeted(sandbox)

  expect(
    await sandbox.call("POST", `/v1/sessions/${chat.id}/goal`, { objective: "Ship" })
  ).toMatchObject({ status: 422, body: { error: expect.stringContaining("Goals are off") } })
  expect(
    await sandbox.call("POST", `/v1/sessions/${randomUUID()}/mode`, { modeId: "plan" })
  ).toMatchObject({ status: 404 })
  expect(await sandbox.call("POST", `/v1/sessions/${chat.id}/mode`, {})).toMatchObject({
    status: 400
  })
})

const forkOf = (sandbox: Sandbox, source: StandInChat) => {
  const fork = sandbox.chats.newChat({ configSelections: { model: "gpt-b" } })
  fork.hasHistory = true
  fork.recovery = { start: fork.start, recap: "Earlier history" }
  const session = {
    id: fork.id,
    agentSessionId: fork.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    createdBy: "user",
    serverId: sandbox.deviceId,
    projectId: sandbox.project.id,
    workspaceId: randomUUID(),
    origin: "codevisor",
    title: "Hello (fork)",
    harnessId: "codex",
    cwd: sandbox.folder,
    forkedFromAgentId: source.id,
    forkedFromAgentMachineId: sandbox.deviceId
  }
  source.answers.set("fork", () => ({
    session,
    start: fork.start,
    sourceAssignmentId: source.start["commandId"]
  }))
  return { fork, session }
}

it("forks a chat's own thread and resumes the fork after a restart", async () => {
  const sandbox = await startSandbox({ codex: settable() })
  const source = await greeted(sandbox)
  const { fork, session } = forkOf(sandbox, source)

  expect(await sandbox.call("POST", `/v1/sessions/${source.id}/fork`)).toMatchObject({
    status: 201,
    body: session
  })
  expect(asksOf(sandbox, "thread/fork")).toMatchObject([{ threadId: "thread-1" }])

  await restarted(sandbox)
  await sandbox.prompt(fork, "more")
  await turnsEnded(fork)
  expect(asksOf(sandbox, "turn/start").at(-1)).toMatchObject({
    threadId: "thread-forked",
    model: "gpt-b",
    input: [{ text: "more" }]
  })
})

it("continues a fork from its history when Codex can't fork the thread", async () => {
  const sandbox = await startSandbox({
    codex: settable({ "thread/fork": { error: { code: -32600, message: "no rollout found" } } })
  })
  const source = await greeted(sandbox)
  const { fork } = forkOf(sandbox, source)

  expect(await sandbox.call("POST", `/v1/sessions/${source.id}/fork`)).toMatchObject({
    status: 201
  })
  await sandbox.prompt(fork, "more")
  await turnsEnded(fork)

  expect(asksOf(sandbox, "turn/start").at(-1)).toMatchObject({
    input: [{ text: "Earlier history\n\nmore" }]
  })
})

it("refuses a fork the cloud made for another chat", async () => {
  const sandbox = await startSandbox({ codex: settable() })
  const source = await greeted(sandbox)
  const { session, fork } = forkOf(sandbox, source)
  source.answers.set("fork", () => ({
    session: { ...session, forkedFromAgentId: randomUUID() },
    start: fork.start,
    sourceAssignmentId: source.start["commandId"]
  }))

  expect(await sandbox.call("POST", `/v1/sessions/${source.id}/fork`)).toMatchObject({
    status: 502,
    body: { error: "Invalid fork returned by Cloud" }
  })
  expect(asksOf(sandbox, "thread/fork")).toEqual([])
})
