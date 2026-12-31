import { execFile } from "node:child_process"
import { mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

import type { CreateSessionOptions } from "@codevisor/agent-runtime"
import { decode, SessionSummary, TranscriptPage, Worktree } from "@codevisor/api"
import { bodyId, jsonRequest, run, start, waitFor } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { setForTest, temporaryHome } from "./stand-in-server.js"

interface ForkSetup {
  readonly canFork?: boolean
  readonly failsToFork?: boolean
}

const git = (args: ReadonlyArray<string>, cwd: string) =>
  promisify(execFile)("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd })

const openForking = async ({ canFork = true, failsToFork = false }: ForkSetup = {}) => {
  const home = realpathSync(temporaryHome())
  setForTest("CODEVISOR_WORKTREES_ROOT", join(home, "worktrees"))
  const running = await start()
  const { agents } = running
  const forkedFrom: Array<string> = []
  const create = agents.createAgentSession.bind(agents)
  vi.spyOn(agents, "createAgentSession").mockImplementation(
    (harness, folder, sink, account, gateway, options?: CreateSessionOptions) => {
      const created = create(harness, folder, sink, account, gateway, options)
      if (options?.forkFrom === undefined) return created
      forkedFrom.push(options.forkFrom)
      if (failsToFork) return Effect.die(new Error("fork failed"))
      return Effect.as(created, `${options.forkFrom}-fork`)
    }
  )
  const load = agents.loadAgentSession.bind(agents)
  vi.spyOn(agents, "loadAgentSession").mockImplementation((...args) =>
    Effect.map(load(...args), (metadata) => ({
      ...metadata,
      skills: { invocationPrefix: "/", skills: [], commands: canFork ? ["fork"] : [] }
    }))
  )
  return { ...running, forkedFrom, home }
}

type Running = Awaited<ReturnType<typeof openForking>>

const post = (running: Running, path: string, body?: object) =>
  jsonRequest(running.server, path, {
    method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })

const openRepository = async (running: Running): Promise<string> => {
  const folder = join(running.home, "recipes")
  mkdirSync(folder)
  await git(["init"], folder)
  await git(["commit", "--allow-empty", "-m", "init"], folder)
  return bodyId(await post(running, "/v1/projects", { folderPath: folder }))
}

const openChat = async (running: Running, fields: object = {}) => {
  const projectId = await openRepository(running)
  const made = await post(running, "/v1/sessions", {
    projectId,
    harnessId: "codex",
    title: "First chat",
    ...fields
  })
  return bodyId(made)
}

const itemsOf = async (running: Running, chat: string) =>
  decode(TranscriptPage)(
    (await jsonRequest(running.server, `/v1/sessions/${chat}/transcript`)).body
  ).items

const say = async (running: Running, chat: string, text: string) => {
  await post(running, `/v1/sessions/${chat}/prompt`, { text })
  await waitFor(async () =>
    (await itemsOf(running, chat)).some((item) => item.role === "assistant" && !item.isGenerating)
  )
}

const forkNow = (running: Running, chat: string) => post(running, `/v1/sessions/${chat}/fork`)

const fork = async (running: Running, chat: string) => {
  let answer = await forkNow(running, chat)
  await waitFor(async () => {
    if (!isStillWorking(answer.body)) return true
    answer = await forkNow(running, chat)
    return false
  })
  return answer
}

const isStillWorking = (body: unknown) =>
  JSON.stringify(body).includes("Wait for the agent to finish")

const forked = async (running: Running, chat: string) => {
  const answer = await fork(running, chat)
  expect(answer.status).toBe(201)
  return decode(SessionSummary)(answer.body)
}

const summaryOf = (running: Running, chat: string) =>
  run(running.services.db.getSessionSummary(chat))

const chatCount = async (running: Running) => (await run(running.services.db.listSessions)).length

describe("forking a chat", () => {
  it("copies the history into a new workspace nested under the chat", async () => {
    const running = await openForking()
    const chat = await openChat(running)
    await say(running, chat, "hello")

    const copy = await forked(running, chat)

    const original = await summaryOf(running, chat)
    expect(copy).toMatchObject({
      forkedFromAgentId: chat,
      createdBy: "user",
      projectId: original.projectId,
      title: "First chat (fork)",
      agentSessionId: `${original.agentSessionId}-fork`
    })
    expect(copy.workspaceId).not.toBe(original.workspaceId)
    expect(running.forkedFrom).toEqual([original.agentSessionId])
    const items = await itemsOf(running, copy.id)
    expect(items.map(({ role, text, origin }) => [role, text, origin])).toEqual([
      ["user", "hello", undefined],
      ["assistant", "Echo: hello", undefined],
      ["user", "Forked from First chat", "fork"]
    ])
  })

  it("nests a fork's fork under the fork and keeps one suffix in the title", async () => {
    const running = await openForking()
    const chat = await openChat(running)
    await say(running, chat, "hello")
    const first = await forked(running, chat)

    expect(await forked(running, first.id)).toMatchObject({
      forkedFromAgentId: first.id,
      title: "First chat (fork)"
    })
  })

  it("stays in the worktree of the chat it came from", async () => {
    const running = await openForking()
    const projectId = await openRepository(running)
    const tree = decode(Worktree)(
      (await post(running, `/v1/projects/${projectId}/worktrees`, { name: "forked work" })).body
    )
    const made = await post(running, "/v1/sessions", {
      projectId,
      harnessId: "codex",
      title: "First chat",
      worktreeName: tree.name
    })
    const chat = bodyId(made)
    await say(running, chat, "hello")

    expect(await forked(running, chat)).toMatchObject({ projectId, worktreeName: tree.name })
  })

  it("leaves no chat behind when the agent can't fork or fails to", async () => {
    for (const [setup, expected] of [
      [{ canFork: false }, [409, { error: "This agent can't fork chats" }]],
      [{ failsToFork: true }, [500, { error: expect.stringContaining("fork failed") }]]
    ] satisfies ReadonlyArray<readonly [ForkSetup, readonly [number, unknown]]>) {
      const running = await openForking(setup)
      const chat = await openChat(running)
      await say(running, chat, "hello")

      const answer = await fork(running, chat)

      expect([answer.status, answer.body]).toEqual(expected)
      expect(await chatCount(running)).toBe(1)
    }
  })

  it("waits for the agent to finish, and for the chat to have one", async () => {
    const running = await openForking()
    const working = await openChat(running)
    await post(running, `/v1/sessions/${working}/prompt`, { text: "slow prompt" })
    const { projectId } = await summaryOf(running, working)
    const unstarted = bodyId(
      await post(running, "/v1/sessions", {
        projectId,
        harnessId: "codex",
        title: "Later",
        deferAgentSession: true
      })
    )

    const answers = [await forkNow(running, working), await forkNow(running, unstarted)]
    running.agents.releasePrompt()

    expect(answers.map(({ status, body }) => [status, body])).toEqual([
      [409, { error: "Wait for the agent to finish before forking this chat" }],
      [409, { error: "Send a message before forking this chat" }]
    ])
  })
})
