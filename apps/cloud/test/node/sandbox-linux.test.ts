import { afterEach, expect, it, vi } from "vitest"

import { environment as runnerEnvironment } from "./sandbox-runner-test-support.ts"
import { fakeSandboxWorld, readySandbox } from "./sandbox-test-support.ts"

const gate = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const allHarnesses = {
  entries: expect.arrayContaining([
    expect.objectContaining({ key: "codex" }),
    expect.objectContaining({ key: "claude-code" }),
    expect.objectContaining({ key: "devin" })
  ])
}

const linux = async () => {
  const world = await fakeSandboxWorld()
  const { catalog, environment } = world.deps
  const account = await catalog.createAccount({
    provider: "daytona",
    values: { apiKey: "dtn_secret" }
  })
  const profile = await catalog.createProfile({
    name: "Linux",
    provider: "daytona",
    accountId: account.id,
    values: { size: "small" }
  })
  const timestamp = { wallMs: 1, counter: 0, deviceId: "mac" }
  await environment.replaceGitSignIns([{ host: "github.com", token: "private-token" }])
  await environment.merge("client-preferences", [{ key: "theme", value: "light", timestamp }])
  await environment.merge(
    "harnesses",
    ["codex", "claude-code", "devin"].map((key) => ({
      key,
      timestamp,
      value: { installed: true, enabled: true }
    }))
  )
  const start = (restoresWorkspace = false) =>
    world.manager.create({
      profileId: profile.id,
      projectId: "project-1",
      restoresWorkspace,
      repoUrl: "https://github.com/octocat/Hello-World.git",
      harnessId: "codex"
    })
  const harnesses = () =>
    world.calls.filter((call) => call.path === "/v1/sync/harnesses").map((call) => call.body)
  return { world, start, harnesses }
}

it("uses the normal Runpod install and clone for new projects and retries of failed runner setups", async () => {
  const { world, manager, deps, request, signIn } = await runnerEnvironment({
    id: "runpod",
    images: false
  })
  await signIn()
  const exec = world.provider.exec
  vi.spyOn(world.provider, "exec").mockImplementation(async (id, command) => {
    if (command.script.includes("--provision"))
      return { exitCode: 1, stdout: "", stderr: "private detail" }
    return exec(id, command)
  })
  const failed = await manager.create(request)
  await world.settled()
  expect.soft(await deps.records.existing(failed.id)).toMatchObject({
    state: "failed",
    error: "The Codevisor runner exited during setup (exit code 1)."
  })

  Object.assign(world.provider, { ephemeralInstallDir: "/opt/codevisor/server" })
  const fresh = await manager.create(request)
  await world.settled()
  await manager.retry(failed.id)
  await world.settled()

  for (const { id } of [fresh, failed]) {
    const sandbox = await deps.records.existing(id)
    expect.soft(sandbox).toMatchObject({ state: "ready", remoteProjectId: "remote-project" })
    expect.soft(sandbox.runner).toBeUndefined()
  }
  expect(world.calls.filter((call) => call.path === "/v1/git/auth/sign-ins")).toHaveLength(2)
})

it.each(["single", "disabled", "multiple"])(
  "uses a server that accepts changes to %s harness settings",
  async (scenario) => {
    const { world, manager, deps, request, signIn } = await runnerEnvironment()
    await signIn()
    const timestamp = { wallMs: 1, counter: 0, deviceId: "mac" }
    const enabled = { installed: true, enabled: true, uninstall: false }
    const entries = [
      { key: "codex", value: { ...enabled, enabled: scenario !== "disabled" }, timestamp }
    ]
    if (scenario === "multiple") entries.push({ key: "opencode", value: enabled, timestamp })
    await deps.environment.merge("harnesses", entries)

    const { id } = await manager.create(request)
    await world.settled()
    const sandbox = await deps.records.existing(id)
    expect(sandbox.state).toBe("ready")
    expect(sandbox.runner).toBeUndefined()
    expect(world.calls.find((call) => call.path === "/v1/sync/harnesses")?.body).toEqual({
      entries: expect.arrayContaining(entries)
    })
  }
)

it("clones with Git credentials while the machine’s harnesses sync, then accepts a later choice", async () => {
  const { world, start, harnesses } = await linux()
  const { records } = world.deps
  const exec = world.provider.exec
  const entered = gate()
  const finish = gate()
  let preferencesAt: string | undefined
  vi.spyOn(world.provider, "exec").mockImplementation(async (id, request) => {
    if (request.stdin?.includes("/v1/sync/settings")) {
      entered.resolve()
      await finish.promise
    }
    if (request.stdin?.includes("/v1/sync/client-preferences")) {
      preferencesAt = (await records.list())[0]?.state
    }
    return exec(id, request)
  })
  const cloned = gate()
  const save = world.deps.services.store.setups.save
  vi.spyOn(world.deps.services.store.setups, "save").mockImplementation(async (lease, next) => {
    await save(lease, next)
    if (next.steps?.some((step) => step.stage === "clone" && step.endedAt)) cloned.resolve()
  })
  const sandbox = await start()
  await Promise.all([entered.promise, cloned.promise])
  const paths = world.calls.map((call) => call.path)
  expect(paths[0]).toBe("/v1/git/auth/sign-ins")
  expect(paths).toContain("/v1/projects/from-git?background=1")
  expect((await records.existing(sandbox.id)).state).not.toBe("ready")
  await world.deps.services.runtime.clock.sleep(500)
  finish.resolve()
  await world.settled()
  const ready = await records.existing(sandbox.id)
  expect(ready.state).toBe("ready")
  expect(ready.steps?.find((step) => step.stage === "sync")?.endedAt).toBe(
    new Date(Date.parse(ready.createdAt) + 500).toISOString()
  )
  expect(preferencesAt).toBe("ready")
  expect(harnesses()).toEqual([allHarnesses])
  await world.manager.chooseHarness(sandbox.id, "claude-code")
  expect((await records.existing(sandbox.id)).harnessId).toBe("claude-code")
  expect(harnesses().at(-1)).toEqual(allHarnesses)
})

it("holds agent launch until the clone completes and keeps the workspace if background sync fails", async () => {
  const world = await fakeSandboxWorld()
  await world.deps.environment.merge("voice", [
    { key: "voice", value: "one", timestamp: { wallMs: 1, counter: 0, deviceId: "mac" } }
  ])
  const exec = world.provider.exec
  const synced = gate()
  const release = gate()
  const save = world.deps.services.store.setups.save
  vi.spyOn(world.deps.services.store.setups, "save").mockImplementation(async (lease, next) => {
    await save(lease, next)
    if (next.steps?.some((step) => step.stage === "sync" && step.endedAt)) synced.resolve()
  })
  vi.spyOn(world.provider, "exec").mockImplementation(async (id, request) => {
    if (request.script.includes("/v1/projects/from-git/clone")) await release.promise
    if (request.stdin?.includes("/v1/sync/voice")) throw new Error("voice unavailable")
    return exec(id, request)
  })
  const pending = readySandbox(world)
  await synced.promise
  expect(world.calls.some((call) => call.path === "/v1/agents")).toBe(false)
  release.resolve()
  const sandbox = await pending
  expect(sandbox).toMatchObject({ state: "ready", agentId: "agent-1" })
  const logs = await world.deps.services.store.log(world.deps.userId, sandbox.id, 100)
  expect(logs.some(({ line }) => line.includes("voice unavailable"))).toBe(true)
})

it("puts the provider's notes about a new sandbox in its setup log", async () => {
  const { world } = await linux()
  const create = world.provider.create.bind(world.provider)
  vi.spyOn(world.provider, "create").mockImplementation(async (...request) => ({
    ...(await create(...request)),
    notes: ["This sandbox starts from the provider's own image."]
  }))

  const sandbox = await readySandbox(world)

  const logs = await world.deps.services.store.log(world.deps.userId, sandbox.id, 100)
  expect(logs.map(({ line }) => line)).toContain(
    "This sandbox starts from the provider's own image."
  )
})

it("fails before cloning or sending harnesses if Git sign-in fails", async () => {
  const { world, start, harnesses } = await linux()
  const exec = world.provider.exec
  vi.spyOn(world.provider, "exec").mockImplementation(async (id, request) => {
    if (request.script.includes("/v1/git/auth/sign-ins")) throw new Error("Git unavailable")
    return exec(id, request)
  })
  const sandbox = await start()
  await world.settled()
  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
    state: "failed",
    error: "Git unavailable"
  })
  expect(harnesses()).toEqual([])
  expect(world.calls.some((call) => call.path.includes("/v1/projects/from-git"))).toBe(false)
  expect(world.provider.machines.size).toBe(0)
})

it("keeps a harness choice made while the first batch is running", async () => {
  const { world, start, harnesses } = await linux()
  const exec = world.provider.exec
  const entered = gate()
  const resume = gate()
  vi.spyOn(world.provider, "exec").mockImplementation(async (id, request) => {
    if (request.stdin?.includes("/v1/sync/settings")) {
      entered.resolve()
      await resume.promise
    }
    return exec(id, request)
  })
  const sandbox = await start()
  await entered.promise
  await world.manager.chooseHarness(sandbox.id, "claude-code")
  resume.resolve()
  await world.settled()
  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
    state: "ready",
    harnessId: "claude-code"
  })
  expect(harnesses()).toContainEqual(allHarnesses)
})

it("stops polling the clone and releases the VM when required sync fails", async () => {
  const { world, start } = await linux()
  const exec = world.provider.exec
  let polls = 0
  const polling = gate()
  const failed = gate()
  vi.spyOn(world.provider, "exec").mockImplementation(async (id, request) => {
    if (request.stdin?.includes("/v1/sync/settings")) {
      await polling.promise
      failed.resolve()
      throw new Error("Settings unavailable")
    }
    if (request.script.includes("/v1/projects/from-git/clone")) {
      polls += 1
      if (polls > 1) throw new Error("Clone polled after sync failed")
      polling.resolve()
      await failed.promise
      return { exitCode: 0, stdout: JSON.stringify({ cloneId: "clone" }), stderr: "" }
    }
    return exec(id, request)
  })
  const sandbox = await start()
  await world.settled()
  expect(await world.deps.records.existing(sandbox.id)).toMatchObject({
    state: "failed",
    error: "Settings unavailable"
  })
  expect(polls).toBe(1)
  expect(world.provider.machines.size).toBe(0)
})

it("preserves both batches when setup stages log concurrently", async () => {
  const world = await fakeSandboxWorld()
  const { id } = await readySandbox(world)
  const { services, userId, log } = world.deps
  await Promise.all([log(id, ["sync", "skills"]), log(id, ["clone", "checkout"])])
  const rows = await services.store.log(userId, id, 4)
  expect(rows.map((row) => row.line).toSorted()).toEqual(["checkout", "clone", "skills", "sync"])
})

it("keeps all harnesses for chats in a restored workspace even when one is selected", async () => {
  const { world, start, harnesses } = await linux()
  const sandbox = await start(true)
  await world.settled()
  expect((await world.deps.records.existing(sandbox.id)).state).toBe("ready")
  expect(harnesses()).toEqual([allHarnesses])
})

afterEach(() => vi.unstubAllGlobals())

it("pins the Linux image and its fallback installer to one stable release", async () => {
  const world = await fakeSandboxWorld()
  Object.assign(world.provider, { supportsLinuxImage: () => true })
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ version: "0.1.120" }))
  vi.stubGlobal("fetch", fetcher)
  const sandbox = await readySandbox(world)
  expect(sandbox.state).toBe("ready")
  expect(fetcher).toHaveBeenCalledTimes(1)
  const machine = world.provider.machines.get(sandbox.providerMachineId ?? "")
  expect(machine?.spec.linuxServerVersion).toBe("0.1.120")
  const command = world.provider.execs[0]?.request
  expect(command?.script).toContain("CODEVISOR_VERSION='0.1.120'")
  expect(command?.script).toContain("from the sandbox image")
  expect(command?.script).not.toContain("invite-token")
  expect(command?.stdin).toContain("invite-token")
})
