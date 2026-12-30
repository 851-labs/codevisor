import { expect, it, vi } from "vitest"

import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

const namespace = "harness-shared-accounts"
const path = "/v1/sync/" + namespace
const key = "shared-claude-1"
const login = (wallMs: number) => ({
  key,
  timestamp: { wallMs, counter: 0, deviceId: "mac" },
  value: {
    id: key,
    harnessId: "claude-code",
    label: "Work",
    createdAt: 1,
    credential: { id: "claude-credential-" + wallMs, key: "k".repeat(43) }
  }
})

const running = async () => {
  const world = await fakeSandboxWorld()
  const { environment } = world.deps
  await environment.merge(namespace, [login(1)])
  const sandbox = await readySandbox(world)
  const updates = () => world.calls.filter((call) => call.path === path).map((call) => call.body)
  world.calls.splice(0)
  return { world, environment, sandbox, updates }
}

const replacement = {
  entries: [
    {
      ...login(2),
      value: { ...login(2).value, credential: { id: "claude-credential-2", cloud: true } }
    }
  ]
}

it("keeps running sandboxes on the latest account references and propagates sign-out", async () => {
  const { world, environment, updates } = await running()
  await world.manager.tend()
  expect(updates()).toEqual([])
  await environment.merge(namespace, [login(2)])
  await world.manager.refreshAccounts()
  await world.settled()
  expect(updates()).toEqual([replacement])
  await world.manager.tend()
  expect(updates()).toEqual([replacement])

  const removed = { key, timestamp: login(3).timestamp, value: null, deleted: true }
  await environment.merge(namespace, [removed])
  await world.manager.tend()
  expect(updates()).toEqual([replacement, { entries: [removed] }])
})

it("catches up a paused sandbox on wake without waiting for another sign-in", async () => {
  const { world, environment, sandbox, updates } = await running()
  await world.manager.stop(sandbox.id)
  await world.settled()
  await environment.merge(namespace, [login(2)])
  await world.manager.refreshAccounts()
  await world.settled()
  await world.manager.tend()
  expect(updates()).toEqual([])

  await world.manager.start(sandbox.id)
  await world.settled()
  expect(updates()).toEqual([replacement])
})

it("retries a missed account change on the next check", async () => {
  const { world, environment, updates } = await running()
  await environment.merge(namespace, [login(2)])
  const exec = world.provider.exec
  let offline = true
  vi.spyOn(world.provider, "exec").mockImplementation(async (id, request) => {
    if (offline && (request.script.includes(path) || request.stdin?.includes(path)))
      throw new Error("Disconnected")
    return exec(id, request)
  })
  await world.manager.tend()
  expect(updates()).toEqual([])
  offline = false
  await world.manager.tend()
  expect(updates()).toEqual([replacement])
})
