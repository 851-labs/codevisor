import { AGENT_START } from "@codevisor/api"
import { expect, it } from "vitest"

import { memoryDatabase } from "../routes/session-test-support.js"
import { run } from "../test-support.js"
import { inModeOfChat } from "./sandbox-agent-mode.js"

it("sends an agent for a sandbox its starter's mode, and leaves everything else as it is", async () => {
  const db = await memoryDatabase()
  const project = await run(db.createProject({ folderPath: "/repo" }))
  const restricted = await run(
    db.createSession({
      projectId: project.id,
      harnessId: "codex",
      configSelections: { model: "a", mode: "read-only" }
    })
  )
  const unrestricted = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
  const order = { harness: "codex", prompt: "Build it" }

  expect(await inModeOfChat(db, AGENT_START, order, restricted.id)).toEqual({
    ...order,
    callerDefaults: { harness: "codex", configSelections: { mode: "read-only" } }
  })
  expect(await inModeOfChat(db, AGENT_START, order, unrestricted.id)).toEqual(order)
  expect(await inModeOfChat(db, "codevisor.agents.list", order, restricted.id)).toEqual(order)
  const repository = { name: "app", repoUrl: "https://github.com/acme/app.git" }
  const brought = {
    ...order,
    callerDefaults: { project: repository, configSelections: { mode: "agent-full-access" } }
  }
  expect(await inModeOfChat(db, AGENT_START, brought, unrestricted.id)).toEqual({
    ...order,
    callerDefaults: { harness: "codex", project: repository }
  })
})
