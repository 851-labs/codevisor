import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { decode, SessionSummary } from "@codevisor/api"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { jsonRequest, makeServices, run, startWithApp, tempDirs } from "../test-support.js"

describe("a new chat's starting picks", () => {
  it("starts a chat an agent creates on its parent's picks", async () => {
    const { agents, services } = await makeServices("server-a")
    const folder = mkdtempSync(join(tmpdir(), "codevisor-session-config-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const parent = await run(
      services.db.createSession({ projectId: project.id, harnessId: "codex" })
    )
    await run(
      services.db.replaceSessionConfigSelections(
        parent.id,
        { model: "model-saved", reasoning: "high", tone: "tone-removed" },
        { tone: "tone-removed" }
      )
    )
    const otherHarness = await run(
      services.db.createSession({ projectId: project.id, harnessId: "other" })
    )
    await run(services.db.replaceSessionConfigSelections(otherHarness.id, { model: "other-model" }))
    const server = await startWithApp(services)
    const create = async (body: Readonly<Record<string, unknown>>) =>
      decode(SessionSummary)(
        (
          await jsonRequest(server, "/v1/sessions", {
            body: JSON.stringify({ projectId: project.id, harnessId: "codex", ...body }),
            method: "POST"
          })
        ).body
      ).configSelections

    const inherited = { model: "model-saved", reasoning: "high" }
    expect(await create({ createdByAgentId: parent.id })).toEqual(inherited)
    expect(
      await create({ createdByAgentId: parent.id, configSelections: { model: "model-picked" } })
    ).toEqual({ model: "model-picked" })
    expect(await create({ createdByAgentId: otherHarness.id })).toBeUndefined()
    const workspace = decode(Schema.Struct({ session: SessionSummary }))(
      (
        await jsonRequest(server, "/v1/workspaces", {
          body: JSON.stringify({
            workspace: {
              id: "ws-child",
              projectId: project.id,
              name: "Child",
              hasCustomName: false
            },
            session: { projectId: project.id, harnessId: "codex", createdByAgentId: parent.id }
          }),
          method: "POST"
        })
      ).body
    )
    expect(workspace.session.configSelections).toEqual(inherited)
    expect(agents.startSelections).toEqual([
      inherited,
      { model: "model-picked" },
      undefined,
      inherited
    ])
  })

  it("gives a fork its source's mode, and a child no more rights than its parent", async () => {
    const { services } = await makeServices("server-a")
    const folder = mkdtempSync(join(tmpdir(), "codevisor-session-modes-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const source = await run(
      services.db.createSession({ projectId: project.id, harnessId: "codex" })
    )
    const availableModes = [
      { id: "plan", name: "Plan", canonicalId: "plan" },
      { id: "look", name: "Read-only", canonicalId: "readOnly" }
    ]
    await run(
      services.db.saveSessionRuntimeState(source.id, {
        modes: { availableModes, currentModeId: "plan" }
      })
    )
    const server = await startWithApp(services)
    const picksOf = async (body: Readonly<Record<string, unknown>>) => {
      const created = await jsonRequest(server, "/v1/sessions", {
        body: JSON.stringify({ projectId: project.id, harnessId: "codex", ...body }),
        method: "POST"
      })
      return decode(SessionSummary)(created.body).configSelections
    }
    const choose = (picks: Readonly<Record<string, string>>) =>
      run(services.db.replaceSessionConfigSelections(source.id, picks))

    await choose({ mode: "look" })
    const picked = { createdByAgentId: source.id, configSelections: { model: "a" } }
    expect(await picksOf({ forkedFromAgentId: source.id })).toEqual({ mode: "look" })
    expect(await picksOf(picked)).toEqual({ model: "a", mode: "look" })

    const planning = { mode: "plan", modeBeforePlan: "look" }
    await choose(planning)
    expect(await picksOf({ forkedFromAgentId: source.id })).toEqual(planning)
    const asking = { mode: "access:ask" }
    expect(await picksOf({ createdByAgentId: source.id })).toEqual(asking)
    expect(await picksOf({ createdByAgentId: source.id, harnessId: "other" })).toEqual(asking)
  })

  it("starts a child on the effort its parent is running when the parent never picked one", async () => {
    const { services } = await makeServices("server-a")
    const folder = mkdtempSync(join(tmpdir(), "codevisor-session-config-"))
    tempDirs.push(folder)
    const project = await run(services.db.createProject({ folderPath: folder }))
    const parent = await run(
      services.db.createSession({ projectId: project.id, harnessId: "codex" })
    )
    await run(
      services.db.saveSessionRuntimeState(parent.id, {
        configOptions: [
          {
            category: "thought_level",
            currentValue: "medium",
            id: "reasoning",
            name: "Reasoning",
            options: [
              { name: "Medium", value: "medium" },
              { name: "High", value: "high" }
            ]
          }
        ]
      })
    )
    const server = await startWithApp(services)

    const created = decode(SessionSummary)(
      (
        await jsonRequest(server, "/v1/sessions", {
          body: JSON.stringify({
            projectId: project.id,
            harnessId: "codex",
            createdByAgentId: parent.id
          }),
          method: "POST"
        })
      ).body
    )

    expect(created.configSelections).toEqual({ reasoning: "medium" })
  })
})
