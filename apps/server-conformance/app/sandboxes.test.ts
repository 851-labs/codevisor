import { execFile } from "node:child_process"
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { jsonRequest, tempDirs } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { openStudio, SLOW, type Sandbox } from "./sandbox-studio.js"
import { setForTest } from "./stand-in-server.js"

const APPLE_CONTAINER = {
  provider: "apple-container",
  account: { machineId: "machine-studio" },
  profile: { cpu: 1, memoryGiB: 2 }
}

const startStudio = () => openStudio(() => Promise.resolve(APPLE_CONTAINER))

test("creates a sandbox, joins it to the account and opens its workspace", async () => {
  const { cloud, containers, studio, deviceId, settled, create } = await startStudio()
  const created = await create({ name: "Garage" })
  expect(created.plan).toEqual(["image", "create", "boot", "signIn", "sync", "clone"])

  const ready = await settled(created.id, "ready")
  const guest = await containers.guest()
  expect(ready).toMatchObject({
    name: "Garage",
    deviceId: guest.deviceId,
    machineId: "guest-1",
    platform: "linux"
  })
  expect(ready.steps.map(({ stage }) => stage)).toEqual(ready.plan)
  expect(ready.steps.every(({ endedAt }) => endedAt !== undefined)).toBe(true)
  expect(guest.machineName).toBe("Garage")

  const [container] = containers.running()
  expect(container).toMatchObject({
    configuration: {
      id: ready.providerMachineId,
      image: expect.stringMatching(/^codevisor-sandbox:/),
      labels: { "codevisor-owner": deviceId, "codevisor-machine": created.id }
    }
  })
  expect(await guest.get("/v1/workspaces")).toMatchObject([
    { id: ready.workspaceId, projectId: ready.remoteProjectId, name: "Garage" }
  ])

  const { lines } = shaped<{
    lines: Array<{ line: string }>
  }>(await studio.get(`/v1/sandboxes/${created.id}/log`))
  const said = lines.map(({ line }) => line).join("\n")
  expect(said).toContain("Installed Codevisor")
  expect(said).toContain("Joining with [invite]")
  expect(said).toContain("Garage joined your account")

  const removed = await jsonRequest(studio.server, `/v1/sandboxes/${created.id}`, {
    method: "DELETE"
  })
  expect(removed).toMatchObject({ status: 200, body: { destroyed: created.id } })
  await vi.waitFor(() => expect(containers.running()).toEqual([]), SLOW)
  expect(cloud.isRegistered(guest.deviceId)).toBe(false)
  expect(await studio.get("/v1/sandboxes")).toEqual([])
})

test("keeps a failed sandbox's reason, cleans up and starts it again on request", async () => {
  const { containers, studio, settled, create, sandbox } = await startStudio()
  containers.refuseNext("no route to the account")
  const created = await create()

  await vi.waitFor(async () => expect((await sandbox(created.id)).state).toBe("failed"), SLOW)
  expect((await sandbox(created.id)).error).toMatch(
    /^Installing Codevisor on the Apple Containers machine failed \(exit 9\):\n[^]*no route to the account/
  )
  expect(containers.running()).toEqual([])

  expect(await studio.post(`/v1/sandboxes/${created.id}/retry`, {})).toMatchObject({ status: 202 })
  await settled(created.id, "ready")
  expect((await studio.post(`/v1/sandboxes/${created.id}/retry`, {})).status).toBe(409)
})

const saysOf = async (
  machine: { items: (chat: string) => Promise<ReadonlyArray<{ role: string; text?: string }>> },
  chat: string
) => (await machine.items(chat)).map(({ role, text }) => `${role}: ${text}`)

test("archives a sandbox with its workspace and brings both back with the chats", async () => {
  const { containers, studio, settled, create, sandbox } = await startStudio()
  const ready = await settled((await create({ name: "Garage" })).id, "ready")
  const guest = await containers.guest()
  const chat = await guest.post("/v1/sessions", {
    projectId: ready.remoteProjectId,
    workspaceId: ready.workspaceId,
    harnessId: "codex",
    title: "Tidy up"
  })
  const { id: chatId } = shaped<{ id: string }>(chat.body)
  await guest.ask(chatId, "sweep the floor")
  await vi.waitFor(
    async () => expect((await saysOf(guest, chatId)).join()).toContain("Echo: sweep the floor"),
    SLOW
  )

  expect((await guest.post(`/v1/workspaces/${ready.workspaceId}/archive`, {})).status).toBeLessThan(
    300
  )
  const archived = await settled(ready.id, "archived")
  expect(archived).toMatchObject({ hasSavedChats: true, workspaceId: ready.workspaceId })
  await vi.waitFor(() => expect(containers.running()).toEqual([]), SLOW)
  const placeholder = async () =>
    shaped<
      Array<{
        id: string
        isArchived: boolean
        name: string
      }>
    >(await studio.get("/v1/workspaces")).find(({ id }) => id === ready.workspaceId)
  expect(await placeholder()).toMatchObject({ isArchived: true, name: "Tidy up" })

  await studio.patch(`/v1/workspaces/${ready.workspaceId}`, { isArchived: false })
  const second = await containers.guest(1)
  await vi.waitFor(async () => {
    const [record] = shaped<Array<Sandbox>>(await studio.get("/v1/sandboxes"))
    expect(record?.error ?? record?.state).toBe("ready")
  }, SLOW)
  expect(await placeholder()).toBeUndefined()
  expect(await second.get("/v1/workspaces")).toMatchObject([
    { id: ready.workspaceId, name: "Tidy up" }
  ])
  expect((await saysOf(second, chatId)).join()).toContain("Echo: sweep the floor")
  await expect(sandbox(ready.id)).resolves.toMatchObject({ error: expect.any(String) })
})

test("starts an agent on a sandbox for a chat and tells the chat how it went", async () => {
  const { containers, studio } = await startStudio()
  const caller = await studio.newChat("Delegate")
  await studio.ask(caller.id, "hello")
  const started = await studio.post("/v1/agents", {
    callerAgentId: caller.id,
    sandbox: "small box",
    title: "Fix the flake",
    prompt: "Fix it",
    labels: { area: "tests" }
  })
  expect(started).toMatchObject({
    status: 202,
    body: { title: "Fix the flake", state: "creating" }
  })

  const guest = await containers.guest()
  const { sandboxId } = shaped<{ sandboxId: string }>(started.body)
  const record = async () => shaped<Sandbox>(await studio.get(`/v1/sandboxes/${sandboxId}`))
  await vi.waitFor(
    async () =>
      expect(await record()).toMatchObject({ state: "ready", agentId: expect.any(String) }),
    SLOW
  )
  const agent = (await record()).agentId ?? ""
  expect(await guest.get(`/v1/sessions/${agent}`)).toMatchObject({
    session: {
      title: "Fix the flake",
      createdByAgentId: caller.id,
      createdByAgentMachineId: "machine-studio",
      labels: { area: "tests" }
    }
  })
  await vi.waitFor(
    async () => expect((await saysOf(studio, caller.id)).join()).toContain("Echo: Fix it"),
    SLOW
  )
})

const execute = promisify(execFile)
const git = async (cwd: string, ...args: ReadonlyArray<string>): Promise<string> => {
  const identity = ["-c", "user.name=Dev", "-c", "user.email=dev@example.com"]
  return (await execute("git", [...identity, ...args], { cwd })).stdout.trim()
}

const temporaryFolder = (): string => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "codevisor-sandbox-git-")))
  tempDirs.push(folder)
  return folder
}

test("clones the project, and restores the branch it was on", async () => {
  const { containers, studio, settled, create } = await startStudio()
  setForTest("CODEVISOR_REPOS_ROOT", temporaryFolder())
  const origin = join(temporaryFolder(), "site.git")
  const folder = temporaryFolder()
  await git(folder, "init", "--quiet", "--bare", origin)
  await git(folder, "init", "--quiet", "--initial-branch", "main")
  writeFileSync(join(folder, "app.ts"), "one\n")
  await git(folder, "add", "--all")
  await git(folder, "commit", "--quiet", "-m", "First")
  await git(folder, "remote", "add", "origin", pathToFileURL(origin).href)
  await git(folder, "push", "--quiet", "origin", "main")
  const project = shaped<{ id: string; repoUrl?: string }>(
    (await studio.post("/v1/projects", { folderPath: folder, name: "Site" })).body
  )
  expect(project.repoUrl).toBe(pathToFileURL(origin).href)

  const ready = await settled((await create({ projectId: project.id })).id, "ready")
  const guest = await containers.guest()
  const projects = shaped<
    Array<{
      id: string
      locations: Array<{ folderPath: string }>
    }>
  >(await guest.get("/v1/projects"))
  const clone =
    projects.find(({ id }) => id === ready.remoteProjectId)?.locations[0]?.folderPath ?? ""
  expect(await git(clone, "log", "--format=%s")).toBe("First")
  await git(clone, "switch", "--quiet", "-c", "feature")
  await git(clone, "commit", "--quiet", "--allow-empty", "-m", "Second")
  await git(clone, "push", "--quiet", "origin", "feature")

  await guest.post(`/v1/workspaces/${ready.workspaceId}/archive`, {})
  expect(await settled(ready.id, "archived")).toMatchObject({ hasSavedWork: true })
  await studio.patch(`/v1/workspaces/${ready.workspaceId}`, { isArchived: false })
  await containers.guest(1)
  const restored = await vi.waitFor(async () => {
    const [record] = shaped<Array<Sandbox>>(await studio.get("/v1/sandboxes"))
    if (record === undefined) throw new Error("The sandbox is gone")
    expect(record.error ?? record.state).toBe("ready")
    return record
  }, SLOW)
  const { lines } = shaped<{
    lines: Array<{ line: string }>
  }>(await studio.get(`/v1/sandboxes/${restored.id}/log`))
  expect(lines.map(({ line }) => line)).toContain("Checked out feature")
})

test("starts a stopped sandbox again and clears away one that is gone", async () => {
  const { containers, studio, settled, create, cloud } = await startStudio()
  const ready = await settled((await create()).id, "ready")
  const guest = await containers.guest()
  containers.setState(ready.providerMachineId, "stopped")
  await vi.waitFor(() => expect(containers.wasStarted(ready.providerMachineId)).toBe(true), SLOW)
  expect(containers.running()[0]?.status.state).toBe("running")

  containers.lose(ready.providerMachineId)
  await vi.waitFor(async () => expect(await studio.get("/v1/sandboxes")).toEqual([]), SLOW)
  expect(cloud.isRegistered(guest.deviceId)).toBe(false)
})
