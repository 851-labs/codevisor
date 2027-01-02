import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { RuntimeEvent } from "@codevisor/agent-runtime"
import type { EventDestinations, RunnerEvents } from "@codevisor/runner"
import { expect, it, vi } from "vitest"

import { defaultServerConfig, startCodevisorServer } from "./server.js"
import type { StartupWork } from "./startup-progress.js"
import { makeServices, run, runningServers, tempDirs } from "./test-support.js"

it("looks only at unfinished chats while it gets ready, and says what it has done", async () => {
  const { services } = await makeServices("server-a")
  const folder = mkdtempSync(join(tmpdir(), "codevisor-startup-work-"))
  tempDirs.push(folder)
  const project = await run(services.db.createProject({ folderPath: folder }))
  const chat = () =>
    run(services.db.createSession({ projectId: project.id, harnessId: "codex" })).then(
      ({ id }) => id
    )
  const chats = [await chat(), await chat(), await chat()]
  for (const id of chats.slice(0, 2)) {
    await run(services.db.appendEvent("session.updated", id, { turnState: "started" }))
  }
  const waiting = eventsThatWaited(chats[0]!, ["one", "two"])
  const onStartupWork = vi.fn<(work: StartupWork) => void>()

  const server = await run(
    startCodevisorServer(
      { ...services, runnerEvents: waiting.events },
      defaultServerConfig({ bootId: "boot", id: "server-a", port: 0, onStartupWork })
    )
  )
  runningServers.push(server)
  const counts = onStartupWork.mock.calls.map(([{ id, completed, total }]) => [
    id,
    completed,
    total
  ])
  await waiting.deliver("later")

  expect(counts).toEqual([
    ["runner-events", 1, 0],
    ["runner-events", 2, 0],
    ["chats", 1, 2],
    ["chats", 2, 2]
  ])
  expect(onStartupWork).toHaveBeenCalledTimes(counts.length)
})

const eventsThatWaited = (chat: string, texts: ReadonlyArray<string>) => {
  let destinations: EventDestinations | undefined
  const deliver = async (text: string): Promise<void> => {
    await destinations?.sinkFor(chat)?.(said(text), () => undefined)
  }
  const events: RunnerEvents = {
    deliverTo: (given) => {
      destinations = given
    },
    delivered: async () => {
      for (const text of texts) await deliver(text)
    }
  }
  return { events, deliver }
}

const said = (text: string): RuntimeEvent => ({
  kind: "session.output",
  subjectId: "agent-1",
  payload: { text }
})
