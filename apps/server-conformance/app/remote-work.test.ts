import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { jsonRequest, tempDirs } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { openCloud, SESSION_TOKEN, type StandInCloud } from "./stand-in-cloud.js"
import { setForTest, temporaryHome } from "./stand-in-server.js"
import { PATIENCE, startMachine, type MachineOptions } from "./tool-machine.js"
import { powershellCommands } from "./windows-exec.js"

const commands =
  process.platform === "win32"
    ? powershellCommands
    : {
        streams: "echo out; echo err >&2; pwd; exit 3",
        long: "printf '\u00e9%.0s' $(seq 1 40000); echo; echo last line",
        background: "echo first; echo second; sleep 30",
        folder: "pwd",
        build: "sleep 1; echo built; exit 2",
        timeout: 300,
        child: (path: string) => `(sleep 2; touch ${path}) & sleep 30`
      }

type Machine = Awaited<ReturnType<typeof startMachine>>

const SLOW = { timeout: 15_000, interval: 50 }

const useOwnHome = () => {
  setForTest("HOME", temporaryHome())
  setForTest("SHELL", "/bin/sh")
}

const startAlone = async () => {
  useOwnHome()
  return startMachine()
}

const joined = async (cloud: StandInCloud, name: string, options: MachineOptions) => {
  const machine = await startMachine(options)
  const { body } = await machine.post("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN,
    machineName: name
  })
  await cloud.waitForLine(shaped<{ deviceId: string }>(body).deviceId)
  return machine
}

const startPair = async () => {
  useOwnHome()
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  const cloud = await openCloud()
  const studio = await joined(cloud, "Studio", { id: "machine-studio", project: "studio-project" })
  const laptop = await joined(cloud, "Laptop", { id: "machine-laptop", project: "laptop-project" })
  await vi.waitFor(async () => {
    expect(
      shaped<{ machines: Array<object> }>(await studio.get("/v1/machines")).machines
    ).toHaveLength(2)
  }, PATIENCE)
  return { studio, laptop }
}

const chatInWorkspace = async (machine: Machine, project: string, folder: string) => {
  const { body } = await machine.post("/v1/workspaces", {
    workspace: {
      id: randomUUID(),
      projectId: project,
      name: "Site",
      hasCustomName: true,
      rootDirectory: folder
    },
    session: { projectId: project, harnessId: "codex", title: "Mirror it" }
  })
  const { session, workspace } = shaped<{ session: { id: string }; workspace: { id: string } }>(
    body
  )
  return { chat: session.id, workspace: workspace.id }
}

const taskOf = async (machine: Machine, id: string) =>
  shaped<{ state: string; exitCode?: number | null }>(await machine.get(`/v1/exec/tasks/${id}`))

const gitIn = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Dev",
      GIT_AUTHOR_EMAIL: "dev@example.com",
      GIT_COMMITTER_NAME: "Dev",
      GIT_COMMITTER_EMAIL: "dev@example.com"
    }
  }).trim()

const site = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "codevisor-mirror-source-")))
  tempDirs.push(root)
  mkdirSync(join(root, "node_modules"))
  writeFileSync(join(root, ".gitignore"), "node_modules/\n")
  writeFileSync(join(root, "node_modules", "dep.js"), "ignored\n")
  writeFileSync(join(root, "app.ts"), "one\n")
  gitIn(root, "init", "--quiet", "--initial-branch", "main")
  gitIn(root, "add", "--all")
  gitIn(root, "commit", "--quiet", "-m", "First")
  gitIn(root, "switch", "--quiet", "-c", "feature")
  return root
}

test("runs a command to the end and says how it went", async () => {
  const { post, folder } = await startAlone()

  const ran = await post("/v1/exec", {
    command: commands.streams,
    cwd: folder
  })
  expect(ran.body).toMatchObject({ exitCode: 3, output: `out\nerr\n${folder}\n`, timedOut: false })
  const { outputPath } = shaped<{ outputPath: string }>(ran.body)
  expect(readFileSync(outputPath, "utf8")).toBe(`out\nerr\n${folder}\n`)

  expect((await post("/v1/exec", { command: " " })).status).toBe(400)
  expect((await post("/v1/exec", { command: "ls", cwd: "/nope/nowhere" })).body).toMatchObject({
    code: "invalid_cwd"
  })
})

test("stops a command that takes too long, with everything it started", async () => {
  const { post, folder } = await startAlone()
  const left = join(folder, "left-behind")

  const ran = await post("/v1/exec", {
    command: commands.child(left),
    timeout: commands.timeout
  })
  expect(ran.body).toMatchObject({ exitCode: null, timedOut: true })
  expect(shaped<{ durationMs: number }>(ran.body).durationMs).toBeLessThan(commands.timeout + 1_700)
  if (process.platform === "win32") {
    const child = Number(readFileSync(left + ".pid", "utf8").trim())
    expect(child).toBeGreaterThan(0)
    expect(() => process.kill(child, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }))
  } else await new Promise((resolve) => setTimeout(resolve, 2_200))
  expect(existsSync(left)).toBe(false)
})

test("keeps only the end of very long output", async () => {
  const { post } = await startAlone()

  const ran = await post("/v1/exec", {
    command: commands.long
  })
  const { output, outputPath } = shaped<{ output: string; outputPath: string }>(ran.body)
  expect(
    output.startsWith(`[10011 earlier characters cut; the full output is in ${outputPath}]\né`)
  ).toBe(true)
  expect(output.endsWith("é\nlast line\n")).toBe(true)
})

test("runs a command in the background, lists it with its workspace, and reports back", async () => {
  const machine = await startAlone()
  const { post, get, folder, items } = machine
  const { chat, workspace } = await chatInWorkspace(machine, "tools-project", folder)
  const tasks = `/v1/workspaces/${workspace}/exec-tasks`

  const started = await post("/v1/exec", {
    command: commands.background,
    description: "Dev server",
    run_in_background: true,
    callerAgentId: chat
  })
  const { taskId } = shaped<{ taskId: string }>(started.body)
  expect(await get("/v1/exec/activity")).toMatchObject({
    running: 1,
    lastWorkedAt: expect.any(String)
  })
  expect(await get(tasks)).toMatchObject({
    items: [{ taskId, sessionId: chat, machine: { machineId: "server-a" } }]
  })
  await vi.waitFor(async () => {
    expect(await get(`${tasks}/${taskId}/output`)).toEqual({ lines: ["first", "second"] })
  }, PATIENCE)

  expect((await post(`${tasks}/${taskId}/stop`, {})).status).toBe(204)
  expect(await get(tasks)).toEqual({ items: [] })
  expect(await taskOf(machine, taskId)).toMatchObject({ state: "stopped", exitCode: null })
  expect(await get("/v1/exec/activity")).toMatchObject({
    running: 0,
    lastActiveAt: expect.any(String),
    lastWorkedAt: null
  })
  await vi.waitFor(async () => {
    const said = (await items(chat)).filter(({ role }) => role === "user").map(({ text }) => text)
    expect(said.at(-1)).toMatch(
      /^<codevisor-event machine=".*" machineId="server-a" type="exec.task_finished" .*state="stopped" description="Dev server">\nfirst\nsecond\n\nFull output: /
    )
  }, SLOW)
})

test("stops a workspace's background commands when it is archived", async () => {
  const machine = await startAlone()
  const { chat, workspace } = await chatInWorkspace(machine, "tools-project", machine.folder)
  const { body } = await machine.post("/v1/exec", {
    command: "sleep 30",
    run_in_background: true,
    callerAgentId: chat
  })
  const { taskId } = shaped<{ taskId: string }>(body)

  await machine.patch(`/v1/workspaces/${workspace}`, { isArchived: true })
  await vi.waitFor(
    async () => expect((await taskOf(machine, taskId)).state).toBe("stopped"),
    PATIENCE
  )
})

test("an agent runs commands on another machine and hears when they finish", async () => {
  const { studio, laptop } = await startPair()
  const { chat } = await chatInWorkspace(studio, "studio-project", studio.folder)
  const tools = await studio.toolsOf(chat)

  const { result } = await tools.result(`async () => {
    const laptop = await machines.get("Laptop")
    const here = await laptop.exec({ command: ${JSON.stringify(commands.folder)}, cwd: ${JSON.stringify(laptop.folder)} })
    const later = await laptop.exec({ command: ${JSON.stringify(commands.build)}, description: "Build", run_in_background: true })
    return { output: here.output, taskId: later.taskId }
  }`)
  expect(result).toMatchObject({ output: `${laptop.folder}\n` })
  const { taskId } = shaped<{ taskId: string }>(result)
  expect(await taskOf(laptop, taskId)).toMatchObject({ state: "running" })
  await vi.waitFor(async () => {
    const said = (await studio.items(chat))
      .filter(({ role }) => role === "user")
      .map(({ text }) => text)
    expect(said.at(-1)).toMatch(
      /^<codevisor-event machine="Laptop" machineId="machine-laptop" type="exec.task_finished" .*state="exited" exitCode="2" description="Build">\nbuilt\n/
    )
  }, SLOW)
})

test("keeps a copy of a workspace on another machine current, and deletes it when stopped", async () => {
  const { studio, laptop } = await startPair()
  const root = site()
  const { chat, workspace } = await chatInWorkspace(studio, "studio-project", root)
  const mirrors = `/v1/workspaces/${workspace}/mirrors`
  const wait = async () =>
    shaped<{
      path: string
      lastSync: object
    }>((await studio.post(`/v1/sessions/${chat}/mirrors/Laptop/wait`, {})).body)

  expect((await studio.post(mirrors, { machine: "Studio" })).status).toBe(400)
  expect((await studio.post(mirrors, { machine: "Nowhere" })).status).toBe(404)
  expect((await studio.post(mirrors, { machine: "Laptop" })).body).toMatchObject({
    workspaceId: workspace,
    machine: { machineId: "machine-laptop", name: "Laptop" }
  })

  const first = await wait()
  expect(first).toMatchObject({
    state: "synced",
    timedOut: false,
    pendingChanges: false,
    lastSync: { files: 2 }
  })
  expect(first.path.startsWith(dirname(laptop.services.attachments.root))).toBe(true)
  expect(readFileSync(join(first.path, "app.ts"), "utf8")).toBe("one\n")
  expect(existsSync(join(first.path, "node_modules"))).toBe(false)
  expect(gitIn(first.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature")
  expect(gitIn(first.path, "rev-parse", "HEAD")).toBe(gitIn(root, "rev-parse", "HEAD"))

  writeFileSync(join(root, "app.ts"), "two\n")
  const second = await wait()
  expect(second).toMatchObject({ lastSync: { files: 1 }, pendingChanges: false })
  expect(readFileSync(join(second.path, "app.ts"), "utf8")).toBe("two\n")
  expect(gitIn(second.path, "status", "--porcelain")).toBe("M  app.ts")

  expect(await studio.get(mirrors)).toMatchObject({ items: [{ state: "synced" }] })
  expect(
    (await jsonRequest(studio.server, `${mirrors}/Laptop`, { method: "DELETE" })).body
  ).toEqual({ stopped: true })
  expect(existsSync(second.path)).toBe(false)
  expect(await studio.get(mirrors)).toEqual({ items: [] })
  expect((await jsonRequest(studio.server, `${mirrors}/Laptop`)).status).toBe(404)
})

test("reports a copy it can't make because the other machine is away", async () => {
  const { studio, laptop } = await startPair()
  const { workspace } = await chatInWorkspace(studio, "studio-project", site())
  await Effect.runPromise(laptop.server.close)
  const mirrors = `/v1/workspaces/${workspace}/mirrors`

  await studio.post(mirrors, { machine: "Laptop" })
  await vi.waitFor(async () => {
    expect(await studio.get(mirrors)).toMatchObject({
      items: [
        {
          state: "failed",
          error: expect.stringContaining("Laptop is offline"),
          pendingChanges: true
        }
      ]
    })
  }, SLOW)
})
