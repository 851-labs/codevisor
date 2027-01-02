import { execFileSync } from "node:child_process"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { jsonRequest, makeServices, run, startWithApp } from "@codevisor/server/src/test-support.js"
import { describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { setForTest, temporaryHome } from "./stand-in-server.js"
import { canMountTinyDisk, mountTinyDisk } from "./tiny-disk.js"

const SOON = { timeout: 15_000, interval: 50 }
const LONG_ENOUGH_TO_TIDY_MS = 2_000
const PROJECT = "3f0c8a52-6d1e-4b7a-9c35-0e2d4b6f8a11"
const ORIGIN = "https://github.com/example/recipes"

interface Storage {
  readonly diskId: string
  readonly connected: boolean
  readonly disks: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly move?: { readonly state: string }
  readonly failure?: string
}

const newMachine = () => {
  const home = temporaryHome()
  const root = join(home, "codevisor")
  const usb = join(home, "USB")
  const mountTable = join(home, "mounts")
  mkdirSync(join(root, "repos"), { recursive: true })
  mkdirSync(usb)
  writeFileSync(join(root, "repos/readme"), "first")
  writeFileSync(mountTable, `/dev/disk9 ${usb} ext4 rw,relatime 0 0\n`)
  setForTest("CODEVISOR_WORKTREES_ROOT", root)
  setForTest("BLOOD_SERVER_MOUNT_TABLE", mountTable)
  return { home, root, usb, mountTable, files: join(usb, "codevisor") }
}

type Machine = ReturnType<typeof newMachine>

type Services = Awaited<ReturnType<typeof makeServices>>["services"]

const startOn = async ({ home }: Machine, prepare?: (services: Services) => Promise<void>) => {
  const { services } = await makeServices("server-a")
  await prepare?.(services)
  const storageMovePath = join(home, "storage-move.json")
  const server = await startWithApp(services, undefined, { storageMovePath })
  const send = (method: string, path: string, body?: unknown) =>
    jsonRequest(server, path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  const storage = async (): Promise<Storage> => shaped((await send("GET", "/v1/storage")).body)
  const settled = async (diskId: string): Promise<Storage> => {
    await vi.waitFor(async () => expect(await storage()).toMatchObject({ diskId }), SOON)
    await vi.waitFor(async () => expect((await storage()).move).toBeUndefined(), SOON)
    return storage()
  }
  return { send, storage, settled, services, storageMovePath }
}

const TINY = "tiny"
const TINY_FILES = 3_000

const addTinyFiles = ({ root }: Machine) => {
  mkdirSync(join(root, TINY))
  for (let index = 0; index < TINY_FILES; index += 1)
    writeFileSync(join(root, TINY, String(index)), "x")
}

const unplug = (machine: Machine) => {
  renameSync(machine.root, machine.files)
  symlinkSync(machine.files, machine.root, process.platform === "win32" ? "junction" : "dir")
  renameSync(machine.usb, `${machine.usb}-away`)
}

const projectWithLostWorkspace = (machine: Machine) => async (services: Services) => {
  const folder = join(machine.home, "recipes")
  execFileSync("git", ["init", "-q", folder])
  execFileSync("git", ["-C", folder, "remote", "add", "origin", ORIGIN])
  await run(services.db.createProject({ id: PROJECT, folderPath: folder }))
  await run(services.db.createWorktree(PROJECT, "waffles", "codevisor/waffles"))
}

const startedAndLooked = async (machine: Machine) => {
  const { services } = await startOn(machine, projectWithLostWorkspace(machine))
  const workspaces = async () =>
    (await run(services.db.listWorktrees(PROJECT))).map(({ name }) => name)
  await vi.waitFor(async () => {
    const [project] = await run(services.db.listProjects)
    expect(project?.repoUrl).toBe(ORIGIN)
  }, SOON)
  return workspaces
}

describe("where a machine keeps its files", () => {
  it("moves them to another disk and back, and keeps their path", async () => {
    const machine = newMachine()
    const { send, storage, settled, storageMovePath } = await startOn(machine)
    expect((await storage()).disks).toMatchObject([{ id: "home" }, { id: machine.usb }])

    const asked = await send("PUT", "/v1/storage", { diskId: machine.usb })

    expect(asked.status).toBe(200)
    expect(await settled(machine.usb)).toMatchObject({ connected: true })
    expect(readlinkSync(machine.root)).toBe(machine.files)
    expect(readFileSync(join(machine.root, "repos/readme"), "utf8")).toBe("first")
    expect(existsSync(`${machine.root}.moved`)).toBe(false)
    expect(existsSync(storageMovePath)).toBe(false)
    expect((await send("POST", "/v1/projects/scratch", {})).status).toBe(201)

    writeFileSync(join(machine.root, "repos/readme"), "second")
    await send("PUT", "/v1/storage", { diskId: "home" })

    await settled("home")
    expect(lstatSync(machine.root).isDirectory()).toBe(true)
    expect(readFileSync(join(machine.root, "repos/readme"), "utf8")).toBe("second")
    expect(readlinkSync(machine.files)).toBe(machine.root)
  })

  it("won't use a folder that holds something else, or a disk it doesn't know", async () => {
    const machine = newMachine()
    mkdirSync(machine.files)
    const { send, storage } = await startOn(machine)

    const taken = await send("PUT", "/v1/storage", { diskId: machine.usb })
    const unknown = await send("PUT", "/v1/storage", { diskId: "/mnt/other" })

    expect(taken).toMatchObject({
      status: 409,
      body: { error: "“USB” already has a folder named “codevisor”." }
    })
    expect(unknown).toMatchObject({
      status: 404,
      body: { error: "That disk isn’t connected." }
    })
    expect(await storage()).toMatchObject({ diskId: "home" })
  })

  it("asks for the disk while it's unplugged", async () => {
    const machine = newMachine()
    unplug(machine)
    const { send, storage } = await startOn(machine)

    const project = await send("POST", "/v1/projects/scratch", {})

    expect(project).toMatchObject({
      status: 409,
      body: { error: "Connect “USB” first. Your workspaces are stored on it." }
    })
    expect(await storage()).toMatchObject({ diskId: machine.usb, connected: false })
  })

  it("forgets a workspace whose folder is gone", async () => {
    const workspaces = await startedAndLooked(newMachine())

    await vi.waitFor(async () => expect(await workspaces()).toEqual([]), SOON)
  })

  it("keeps every workspace while the disk is unplugged", async () => {
    const machine = newMachine()
    unplug(machine)
    const workspaces = await startedAndLooked(machine)

    await sleep(LONG_ENOUGH_TO_TIDY_MS)

    expect(await workspaces()).toEqual(["waffles"])
  })

  it.skipIf(!canMountTinyDisk())(
    "says in plain words that the disk filled up while copying",
    async () => {
      const machine = newMachine()
      addTinyFiles(machine)
      mountTinyDisk(machine.usb)
      const { send, storage } = await startOn(machine)

      await send("PUT", "/v1/storage", { diskId: machine.usb })

      await vi.waitFor(
        async () => expect((await storage()).failure).toBe("“USB” ran out of space."),
        SOON
      )
      expect(await storage()).toMatchObject({ diskId: "home", connected: true })
      expect(existsSync(`${machine.files}.moving`)).toBe(false)
    }
  )

  it("says that the disk was pulled while copying", async () => {
    const machine = newMachine()
    addTinyFiles(machine)
    const { send, storage } = await startOn(machine)

    await send("PUT", "/v1/storage", { diskId: machine.usb })
    while (!existsSync(join(`${machine.files}.moving`, TINY))) await sleep(1)
    writeFileSync(machine.mountTable, "")
    renameSync(machine.usb, `${machine.usb}-away`)
    mkdirSync(machine.usb)

    await vi.waitFor(
      async () => expect((await storage()).failure).toBe("“USB” was disconnected."),
      SOON
    )
    expect(await storage()).toMatchObject({ diskId: "home", connected: true })
    expect(lstatSync(machine.root).isDirectory()).toBe(true)
    expect(readdirSync(machine.usb)).toEqual([])
    expect(readFileSync(join(machine.root, "repos/readme"), "utf8")).toBe("first")
  })

  it("finishes a move the last run started", async () => {
    const machine = newMachine()
    mkdirSync(join(`${machine.files}.moving`, "repos"), { recursive: true })
    writeFileSync(join(`${machine.files}.moving`, "repos/readme"), "stale")
    const record = {
      diskId: machine.usb,
      diskName: "USB",
      destination: machine.files,
      previous: `${machine.root}.moved`,
      trustBefore: 0
    }
    writeFileSync(join(machine.home, "storage-move.json"), JSON.stringify(record))

    const { settled } = await startOn(machine)

    await settled(machine.usb)
    expect(readFileSync(join(machine.root, "repos/readme"), "utf8")).toBe("first")
  })
})
