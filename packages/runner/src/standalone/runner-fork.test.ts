import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { RunnerChatRecovery, SessionSummary } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect } from "effect"
import { expect, it, onTestFinished, vi } from "vitest"

import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands, type ChatCommandsOptions } from "./chat-commands.js"
import { recordingRuntime } from "./recording-runtime.test-support.js"

const sourceId = "A003964B-38D0-4EBB-88E2-E9C184800720"
const targetId = "37EA50DA-566C-49AA-AC4D-424F127B4280"
const prompt = {
  type: "prompt",
  assignmentId: "new",
  promptId: "first",
  text: "Continue"
} as const

const setup = () => {
  const cwd = mkdtempSync(join(tmpdir(), "runner-fork-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const bindings = openChatBindings(cwd)
  const source = { assignmentId: "original", harnessId: "codex", cwd, agentSessionId: "thread" }
  const start: RunnerChatRecovery["start"] = {
    type: "start",
    commandId: "new",
    harnessId: "codex",
    cwd,
    configSelections: { effort: "high" }
  }
  const session: SessionSummary = {
    id: targetId,
    agentSessionId: targetId,
    createdAt: "2026-01-01T00:00:00.000Z",
    createdBy: "user",
    serverId: "runner",
    projectId: "project",
    workspaceId: "workspace",
    origin: "codevisor",
    title: "Investigation (fork)",
    harnessId: "codex",
    configSelections: start.configSelections,
    cwd,
    forkedFromAgentId: sourceId,
    forkedFromAgentMachineId: "runner"
  }
  const sessionRequest = vi.fn<NonNullable<ChatCommandsOptions["sessionRequest"]>>(
    async (id, action) => {
      if (id === sourceId && action === "fork")
        return { session, sourceAssignmentId: "original", start }
      if (id === targetId && action === "controls")
        return { start, modeId: null, goal: null, hasHistory: true }
      throw new Error(`Unexpected request ${id}/${action}`)
    }
  )
  const recover = vi.fn<ChatCommandsOptions["recover"]>(async () => ({
    start,
    recap: "Earlier history"
  }))
  const events: string[] = []
  const launch = () => {
    const agent = recordingRuntime()
    const create = vi.fn(agent.runtime.createAgentSession)
    const commands = makeChatCommands({
      bindings: openChatBindings(cwd),
      runtime: { ...agent.runtime, createAgentSession: create },
      account: async (_binding, id) => ({ id, profileKind: "managed" }),
      tools: (id) => ({ name: "gateway", url: "http://localhost", bearerToken: id }),
      sessionRequest,
      recover,
      log: () => undefined,
      sink: (id) => () => {
        events.push(id)
      }
    })
    const followUp = async () => {
      await commands.run(targetId, prompt)
      agent.finishTurn()
      await commands.idle()
    }
    return { commands, create, followUp, calls: agent.calls }
  }
  return { bindings, cwd, source, session, start, sessionRequest, events, recover, launch }
}

it("forks the bound Codex thread with the new chat's tools, sink and settings, then resumes it after restart", async () => {
  const { bindings, cwd, source, session, sessionRequest, events, recover, launch } = setup()
  bindings.set(sourceId, source)
  const { commands, create, calls } = launch()
  const summary = await commands.fork(sourceId)

  expect(summary).toEqual(session)
  expect(sessionRequest).toHaveBeenCalledWith(sourceId, "fork", "", {})
  expect(create).toHaveBeenCalledWith(
    "codex",
    cwd,
    expect.any(Function),
    expect.objectContaining({ id: targetId }),
    expect.objectContaining({ bearerToken: targetId }),
    { forkFrom: "thread", configSelections: { effort: "high" } }
  )
  const emit = create.mock.calls[0]![2]
  await emit({ kind: "session.updated", subjectId: "agent-1", payload: { title: "Investigation" } })
  expect(events).toEqual([targetId])
  expect(calls).not.toContain("config agent-1 effort high")
  const saved = openChatBindings(cwd)
  expect(saved.get(sourceId)).toEqual(source)
  expect(saved.get(targetId)).toMatchObject({ agentSessionId: "agent-1", assignmentId: "new" })

  const restarted = launch()
  await restarted.followUp()
  expect(restarted.calls).toContain("prompt agent-1 Continue")
  expect(recover).not.toHaveBeenCalled()
})

it.each(["missing", "stale", "different checkout", "needs recap"])(
  "uses Cloud history on the first prompt when the source binding is %s",
  async (reason) => {
    const { bindings, source, launch, recover } = setup()
    if (reason === "stale") bindings.set(sourceId, { ...source, assignmentId: "retired" })
    if (reason === "different checkout") bindings.set(sourceId, { ...source, cwd: "/elsewhere" })
    if (reason === "needs recap") bindings.set(sourceId, { ...source, needsRecap: true })
    const { commands, create, calls, followUp } = launch()

    await commands.fork(sourceId)
    expect(create).not.toHaveBeenCalled()
    await followUp()
    expect(recover).toHaveBeenCalledWith(targetId, "first")
    expect(calls).toContain("prompt agent-1 Earlier history\n\nContinue")
  }
)

it("keeps a committed fork recoverable if Codex no longer has the source thread", async () => {
  const { bindings, source, session, launch, cwd } = setup()
  bindings.set(sourceId, source)
  const { commands, create, calls, followUp } = launch()
  create.mockReturnValueOnce(
    Effect.fail(new AgentRuntimeError({ operation: "createSession", message: "thread not found" }))
  )

  expect(await commands.fork(sourceId)).toEqual(session)
  expect(openChatBindings(cwd).get(targetId)).toBeUndefined()
  await followUp()
  expect(calls).toContain("prompt agent-1 Earlier history\n\nContinue")
  expect(openChatBindings(cwd).get(sourceId)).toEqual(source)
})

it("refuses a running turn before creating a chat and propagates Cloud assignment failures", async () => {
  const { bindings, source, launch, sessionRequest } = setup()
  bindings.set(sourceId, { ...source, promptId: "busy" })
  await expect(launch().commands.fork(sourceId)).rejects.toMatchObject({ status: 409 })
  expect(sessionRequest).not.toHaveBeenCalled()

  bindings.set(sourceId, source)
  sessionRequest.mockRejectedValueOnce(new HttpFailure(403, "Not assigned"))
  const { commands, create } = launch()
  await expect(commands.fork(sourceId)).rejects.toMatchObject({ status: 403 })
  expect(create).not.toHaveBeenCalled()
})

it("rejects a fork of another chat before passing any thread to Codex", async () => {
  const { bindings, source, session, start, sessionRequest, launch } = setup()
  bindings.set(sourceId, source)
  sessionRequest.mockResolvedValueOnce({
    session: { ...session, forkedFromAgentId: crypto.randomUUID() },
    sourceAssignmentId: source.assignmentId,
    start
  })
  const { commands, create } = launch()
  await expect(commands.fork(sourceId)).rejects.toMatchObject({ status: 502 })
  expect(create).not.toHaveBeenCalled()
})
