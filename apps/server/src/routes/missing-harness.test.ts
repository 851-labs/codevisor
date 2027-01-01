import { AgentRuntimeError } from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { expect, it } from "vitest"

import { bodyId, jsonRequest, listSubjectEvents, waitFor } from "../test-support.js"
import { setUp } from "./bot-test-support.js"

it("says plainly that the agent isn't installed when its program is missing", async () => {
  const running = await setUp()
  await running.addProject("missing-project", "missing")
  const chat = bodyId(
    await jsonRequest(running.server, "/v1/sessions", {
      body: JSON.stringify({
        projectId: "missing-project",
        harnessId: "codex",
        deferAgentSession: true
      }),
      method: "POST"
    })
  )
  Object.assign(running.agents, {
    createAgentSession: () =>
      Effect.fail(
        new AgentRuntimeError({
          operation: "createSession",
          message: "codex not found on PATH or in the Codex app"
        })
      )
  })

  await jsonRequest(running.server, `/v1/sessions/${chat}/prompt`, {
    body: JSON.stringify({ text: "hello" }),
    method: "POST"
  })

  const errors = () =>
    listSubjectEvents(running.services, chat).filter(({ kind }) => kind === "session.error")
  await waitFor(() => errors().length > 0)
  expect(errors().map(({ payload }) => payload)).toEqual([
    expect.objectContaining({
      stopKind: "notInstalled",
      message:
        "Codex isn't installed on this machine. Install it in Settings, then send your message again."
    })
  ])
})
