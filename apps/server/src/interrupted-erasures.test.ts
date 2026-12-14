import { existsSync } from "node:fs"

import { expect, it } from "vitest"

import { finishInterruptedErasures, type ErasureCleanup } from "./interrupted-erasures.js"
import { createBot, decodeBot, listBots, setUp } from "./routes/bot-test-support.js"
import { defaultServerConfig, makeEventFanout } from "./server.js"
import type { CodevisorServerServices } from "./server.js"
import { idleRouteState, listEvents, makeServices, run } from "./test-support.js"

const cleanupFor = async (services: CodevisorServerServices): Promise<ErasureCleanup> => ({
  services,
  config: defaultServerConfig({ bootId: "test-boot", id: "server-a", port: 0 }),
  fanout: await run(makeEventFanout),
  routeState: idleRouteState(),
  pause: () => Promise.resolve()
})

it("finishes deleting a chat whose delete a restart interrupted", async () => {
  const { services } = await makeServices()
  const project = await run(services.db.createProject({ folderPath: "/tmp/interrupted-chat" }))
  const doomed = await run(services.db.createSession({ projectId: project.id, harnessId: "codex" }))
  const kept = await run(services.db.createSession({ projectId: project.id, harnessId: "codex" }))
  await run(services.db.beginSessionErasure(doomed.id))

  await finishInterruptedErasures(await cleanupFor(services))

  expect((await run(services.db.listSessions)).map((chat) => chat.id)).toEqual([kept.id])
  expect(await run(services.db.listSessionErasures)).toEqual([])
  expect(listEvents(services)).toContainEqual(
    expect.objectContaining({ kind: "session.deleted", subjectId: doomed.id })
  )
})

it("finishes removing a bot whose removal a restart interrupted", async () => {
  const running = await setUp()
  await running.addProject("api-project", "api")
  const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
  await run(running.services.db.beginSessionErasure(bot.sessionId))

  await finishInterruptedErasures(await cleanupFor(running.services))

  expect(await listBots(running)).toEqual([])
  expect(existsSync(bot.rootPath)).toBe(false)
  expect(await run(running.services.db.listSessionErasures)).toEqual([])
})
