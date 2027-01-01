import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { appendAndPublish, makeEventFanout } from "../server-context.js"
import { harnesses } from "../test-support-stubs.js"
import {
  jsonRequest,
  makeServices,
  run,
  runningServers,
  startWithApp,
  tempDirs
} from "../test-support.js"

const PROGRAMS = ["codex", "claude-code", "grok-build", "opencode", "cursor"]

const setUpFolders = async () => {
  const { agents, services } = await makeServices("server-a")
  const fanout = await run(makeEventFanout)
  const server = await startWithApp(services, fanout)
  runningServers.push(server)
  const root = mkdtempSync(join(tmpdir(), "codevisor-switches-"))
  tempDirs.push(root)
  agents.installed.splice(0)
  agents.installed.push(...PROGRAMS.map((id) => ({ ...harnesses[0]!, id })))
  const folders = Array.from({ length: 10 }, (_, index) => join(root, `tree-${index}`))
  for (const folder of folders) {
    mkdirSync(folder)
    agents.projectSettings.set(folder, "same repository")
  }
  const open = (folder: string, query = "&harnessId=codex&check=known") =>
    jsonRequest(server, `/v1/capabilities?cwd=${encodeURIComponent(folder)}${query}`)
  const signIn = () => appendAndPublish(services.db, fanout, "harness.auth.updated", "codex", {})
  return { agents, folders, open, signIn }
}

describe("switching between chats", () => {
  it("starts the chat's own program once over ten switches between folders", async () => {
    const { agents, folders, open } = await setUpFolders()

    for (const folder of folders) {
      expect((await open(folder)).body).toMatchObject({
        harnesses: [{ harness: { id: "codex" }, configOptions: [{ id: "model" }, {}] }]
      })
    }

    expect(agents.inspections).toEqual([["codex", folders[0]]])
  })

  it("starts each program once when a client asks for all of them on every switch", async () => {
    const { agents, folders, open } = await setUpFolders()

    for (const folder of folders) await open(folder, "")

    expect(agents.inspections.map(([harnessId]) => harnessId).toSorted()).toEqual(
      PROGRAMS.toSorted()
    )
  })

  it("starts nothing for a new chat in a project with its own settings", async () => {
    const { agents, folders, open } = await setUpFolders()
    await open(folders[0]!, "")
    agents.inspections.splice(0)
    for (const folder of folders) agents.projectSettings.set(folder, folder)

    for (const folder of folders) {
      const { body } = await open(folder, "&check=known")
      expect(body).toMatchObject({
        harnesses: PROGRAMS.map((id) => ({ harness: { id }, configOptions: [{ id: "model" }, {}] }))
      })
    }

    expect(agents.inspections).toEqual([])
  })

  it("checks a program again when it or its settings changed, and on a refresh", async () => {
    const { agents, folders, open } = await setUpFolders()
    const [first, second] = [folders[0]!, folders[1]!]
    await open(first)

    agents.programs.set("codex", "updated")
    await open(first)
    await open(second)
    expect(agents.inspections).toHaveLength(2)

    agents.projectSettings.set(second, "own settings")
    await open(second)
    await open(first)
    expect(agents.inspections).toHaveLength(3)

    await open(first, "&harnessId=codex&check=now")
    expect(agents.inspections).toHaveLength(4)
  })

  it("checks a program again once after its account changed", async () => {
    const { agents, folders, open, signIn } = await setUpFolders()
    await open(folders[0]!)

    await signIn()
    await open(folders[0]!)
    await open(folders[1]!)

    expect(agents.inspections).toHaveLength(2)
  })
})
