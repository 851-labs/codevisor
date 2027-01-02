import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { pauseForUpdate, restartStatePaths, stopServer } from "./restart-test-support.js"
import type { RunningCodevisorServer } from "./server.js"
import {
  bodyId,
  jsonRequest,
  makeServices,
  run,
  startWithApp,
  tempDirs,
  waitFor
} from "./test-support.js"
import { field } from "./unknown-values.js"

const sandboxPause = { reason: "sandboxPause" }

const say = (server: RunningCodevisorServer, chat: string, text: string) =>
  jsonRequest(server, `/v1/sessions/${chat}/prompt`, {
    method: "POST",
    body: JSON.stringify({ text })
  })

const sandbox = async () => {
  const { agents, services } = await makeServices("server-a")
  const paths = restartStatePaths()
  const start = () => startWithApp(services, undefined, paths)
  const openChat = async (server: RunningCodevisorServer) => {
    const folderPath = mkdtempSync(join(tmpdir(), "codevisor-sandbox-pause-"))
    tempDirs.push(folderPath)
    const project = await jsonRequest(server, "/v1/projects", {
      method: "POST",
      body: JSON.stringify({ folderPath })
    })
    const chat = await jsonRequest(server, "/v1/sessions", {
      method: "POST",
      body: JSON.stringify({ harnessId: "codex", projectId: bodyId(project), title: "Chat" })
    })
    const id = bodyId(chat)
    await say(server, id, "hello")
    await waitFor(async () => {
      const { items } = await run(services.db.getTranscriptPage(id, undefined, 1))
      return items.at(-1)?.role === "assistant" && items.at(-1)?.isGenerating === false
    })
    return id
  }
  const heard = (): ReadonlyArray<string> =>
    agents.prompts.map(([, input]) => (typeof input === "string" ? input : input.text))
  return { services, start, openChat, heard }
}

describe("waking a paused sandbox", () => {
  it("tells the agent which commands the pause ended, with the words to start them again", async () => {
    const { services, start, openChat, heard } = await sandbox()
    const server = await start()
    const chat = await openChat(server)
    await run(
      services.db.appendEvent("session.updated", chat, {
        backgroundTasks: [
          {
            id: "b1",
            description: "Build the app",
            command: "make -j8 app",
            status: "running",
            taskType: "local_bash"
          }
        ]
      })
    )
    await pauseForUpdate(server, sandboxPause)
    await stopServer(server)

    await start()
    await waitFor(() => heard().length === 2)

    expect(heard()[1]).toMatch(/This sandbox was paused from 20\S+Z to 20\S+Z\./)
    expect(heard()[1]).toContain("- Build the app: `make -j8 app`")
    expect(heard()[1]).not.toContain("updated")
  })

  it("starts no turn when nothing was listed, and says it once with the next message", async () => {
    const { start, openChat, heard } = await sandbox()
    const server = await start()
    const chat = await openChat(server)
    await pauseForUpdate(server, sandboxPause)
    await stopServer(server)

    const woken = await start()
    await say(woken, chat, "how far are you?")
    await waitFor(() => heard().length === 2)
    await waitFor(
      async () =>
        field((await jsonRequest(woken, `/v1/sessions/${chat}/agent`)).body, "state") !== "working"
    )
    await say(woken, chat, "and now?")
    await waitFor(() => heard().length === 3)
    const later = await openChat(woken)

    expect(heard()[1]).toMatch(
      /This sandbox was paused from [^]*detached[^]*\n\nhow far are you\?$/
    )
    expect(heard()[2]).toBe("and now?")
    expect(heard()[3]).toBe("hello")
    expect(later).not.toBe(chat)
  })

  it("says nothing of a pause after an update, or after a pause that was called off", async () => {
    const { start, openChat, heard } = await sandbox()
    const server = await start()
    const chat = await openChat(server)
    await pauseForUpdate(server, sandboxPause)
    await jsonRequest(server, "/v1/restart/drain", { method: "DELETE" })
    await pauseForUpdate(server)
    await stopServer(server)

    await say(await start(), chat, "go on")
    await waitFor(() => heard().length === 2)

    expect(heard()[1]).toBe("go on")
  })
})
