import { afterEach, expect, it, vi } from "vitest"

import {
  agentsStub,
  cleanupLifecycleTests,
  fakeSpawner,
  fakeTerminal,
  harness,
  installableDefinition,
  jsonResponse,
  makeBinDir,
  makeDb,
  waitForLifecycleSettle
} from "./harness-lifecycle-test-support.js"
import { makeHarnessLifecycleManager } from "./harness-lifecycle.js"

afterEach(cleanupLifecycleTests)

it("explicit checks clear failed updates, and leave installs alone, running or failed", async () => {
  const db = await makeDb()
  const bin = makeBinDir(["npm"])
  const { processes, spawnShell } = fakeSpawner()
  const { terminal } = fakeTerminal()
  const lifecycle = makeHarnessLifecycleManager({
    agents: agentsStub([installableDefinition], [harness("fake-cli", "/fake/cli", "1.0")]),
    db,
    fetchImpl: async () => jsonResponse({ "dist-tags": { latest: "2.0" } }),
    spawnShell,
    terminal,
    resolveEnv: async () => ({ PATH: bin })
  })
  const inventory = [harness("fake-cli", "/fake/cli", "1.0")]
  await lifecycle.beginInstall("fake-cli", "npm")
  await lifecycle.checkForUpdates(true)
  expect((await lifecycle.decorateHarnesses(inventory))[0]?.lifecycle?.phase).toBe("installing")
  const settled = waitForLifecycleSettle(lifecycle)
  processes[0]?.emitExit(1)
  await settled
  await lifecycle.checkForUpdates()
  expect((await lifecycle.decorateHarnesses(inventory))[0]?.lifecycle?.phase).toBe("failed")
  await lifecycle.checkForUpdates(true)
  expect((await lifecycle.decorateHarnesses(inventory))[0]?.lifecycle?.phase).toBe("failed")

  lifecycle.clearFailure("fake-cli")
  await lifecycle.prepareUpdate("fake-cli")
  const applied = lifecycle.applyUpdate("fake-cli")
  await vi.waitFor(() => expect(processes).toHaveLength(2))
  processes[1]?.emitExit(1)
  await expect(applied).resolves.toBe(false)
  expect((await lifecycle.decorateHarnesses(inventory))[0]?.lifecycle?.phase).toBe("failed")
  await lifecycle.checkForUpdates(true)
  expect((await lifecycle.decorateHarnesses(inventory))[0]?.lifecycle).toBeUndefined()
})
