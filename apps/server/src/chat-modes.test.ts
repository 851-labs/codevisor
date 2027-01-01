import type { SessionSummary } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import {
  claudeCode,
  codex,
  startScriptedMachine,
  type ScriptedAgent,
  type ScriptedMachine
} from "./scripted-agents-test-support.js"
import { bodyId, jsonRequest, listSubjectEvents, waitFor } from "./test-support.js"
import { field } from "./unknown-values.js"

const post = (machine: ScriptedMachine, path: string, body: unknown) =>
  jsonRequest(machine.server(), path, { body: JSON.stringify(body), method: "POST" })

const openChat = async (
  agent: ScriptedAgent,
  configSelections?: SessionSummary["configSelections"]
) => {
  const machine = await startScriptedMachine(agent)
  const project = await post(machine, "/v1/projects", { folderPath: machine.folder })
  const created = await post(machine, "/v1/sessions", {
    harnessId: agent.harnessId,
    projectId: bodyId(project),
    title: "Modes",
    deferAgentSession: true,
    ...(configSelections && { configSelections })
  })
  return openedChat(machine, bodyId(created))
}

const openedChat = (machine: ScriptedMachine, id: string) => {
  const errors = () =>
    listSubjectEvents(machine.services, id)
      .filter(({ kind }) => kind === "session.error")
      .map(({ payload }) => field(payload, "message"))
  const say = async (text: string) => {
    const turns = machine.rights().length
    const failures = errors().length
    expect((await post(machine, `/v1/sessions/${id}/prompt`, { text })).status).toBe(202)
    await waitFor(() => machine.rights().length > turns || errors().length > failures)
  }
  const choose = (modeId: string) => post(machine, `/v1/sessions/${id}/mode`, { modeId })
  return { machine, id, say, choose, errors }
}

const agents = [
  {
    agent: codex,
    restricted: "read-only",
    words: { full: "dangerFullAccess", restricted: "readOnly" }
  },
  {
    agent: claudeCode,
    restricted: "default",
    words: { full: "bypassPermissions", restricted: "default" }
  }
]

describe.skipIf(process.platform === "win32").each(agents)(
  "the mode of a $agent.harnessId chat",
  ({ agent, restricted, words }) => {
    it("is kept when the server restarts between two messages", async () => {
      const { machine, say, choose } = await openChat(agent)
      await say("first")
      expect((await choose(restricted)).status).toBe(202)
      await say("second")

      await machine.restart()
      await say("third")

      expect(machine.rights()).toEqual([words.full, words.restricted, words.restricted])
    })

    it("holds a message back when the agent can't work in it, until another one is chosen", async () => {
      const { machine, say, choose, errors } = await openChat(agent, { mode: "retired" })

      await say("first")

      expect(machine.rights()).toEqual([])
      expect(errors()).toEqual([
        expect.stringMatching(/“retired”.*Nothing was sent\. Choose a mode for this chat/)
      ])

      expect((await choose(restricted)).status).toBe(202)
      await say("second")
      expect(machine.rights()).toEqual([words.restricted])
    })
  }
)
