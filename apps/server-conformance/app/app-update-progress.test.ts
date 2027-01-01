import type { UpdateApplyState } from "@codevisor/api"
import type { CodevisorServerUpdater } from "@codevisor/server/src/server-context-types.js"
import { jsonRequest, makeServices, startWithApp } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { setForTest } from "./stand-in-server.js"
import { PATIENCE } from "./tool-machine.js"

const LONG_AGO = "2000-01-01T00:00:00.000Z"

const soon = () => new Date(Date.now() + 1_000).toISOString()

const appThatReports = () => {
  const said: { lastApply?: UpdateApplyState } = {}
  const updater: CodevisorServerUpdater = {
    apply: async () => undefined,
    check: async () => ({
      channel: "stable",
      checkedAt: "2026-06-30T00:00:00.000Z",
      currentVersion: "0.1.0",
      currentBuildNumber: 100,
      latestVersion: "0.2.0",
      latestBuildNumber: 200,
      migrationState: "idle",
      updateAvailable: true,
      ...said
    })
  }
  return { said, updater }
}

test("shows how far the app is with an update, and goes on when that fails", async () => {
  setForTest("BLOOD_SERVER_IS_BESIDE_APP", "1")
  const { services } = await makeServices("server-progress")
  const { said, updater } = appThatReports()
  const server = await startWithApp(services, undefined, { updater })
  const shownProgress = async () =>
    shaped<{ lastApply?: UpdateApplyState }>((await jsonRequest(server, "/v1/update")).body)
      .lastApply
  await jsonRequest(server, "/v1/update/apply", { method: "POST" })
  await vi.waitFor(
    async () => expect(await shownProgress()).toMatchObject({ state: "installing" }),
    PATIENCE
  )

  const original = (await jsonRequest(server, "/v1/updates/run")).body
  const retry = await jsonRequest(server, "/v1/updates/run", {
    method: "POST",
    body: JSON.stringify({ harnessIds: [], serverChannel: "stable" })
  })
  expect(retry.status).toBe(202)
  expect(retry.body).toMatchObject({
    run: original,
    server: { accepted: true, targetVersion: "0.2.0", targetBuildNumber: 200 }
  })
  const at = soon()
  for (const progress of [0.42, 0.75]) {
    said.lastApply = { state: "installing", message: "Downloading…", progress, at }
    await vi.waitFor(async () => expect(await shownProgress()).toEqual(said.lastApply), PATIENCE)
  }

  expect((await jsonRequest(server, "/v1/restart/drain")).body).toMatchObject({ state: "idle" })

  said.lastApply = { state: "installing", message: "Downloading…", progress: 0.9, at: LONG_AGO }
  await vi.waitFor(
    async () => expect(await shownProgress()).not.toHaveProperty("progress"),
    PATIENCE
  )

  said.lastApply = { state: "failed", message: "There isn't enough room.", at: soon() }
  await vi.waitFor(async () => expect(await shownProgress()).toEqual(said.lastApply), PATIENCE)
  await vi.waitFor(
    async () =>
      expect((await jsonRequest(server, "/v1/updates/run")).body).toMatchObject({ state: "idle" }),
    PATIENCE
  )
})
