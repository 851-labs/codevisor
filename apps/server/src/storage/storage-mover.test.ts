import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  incomingFolder,
  runCopyJob,
  storagePlace,
  switchStorage,
  type StorageDisk
} from "@codevisor/worktrees"
import { describe, expect, it, onTestFinished } from "vitest"

import type { PauseForMove } from "../paused-turns.js"
import { idleRestartCoordinator } from "../test-support-stubs.js"
import { makeStorageFiles } from "./storage-files.js"
import { makeMemoryStorageJournal, type StorageJournal } from "./storage-journal.js"
import { makeStorageMover, type StorageMoverDeps } from "./storage-mover.js"

const plenty = 1_000_000_000

const makeMachine = (overrides: Partial<StorageMoverDeps> = {}, freeBytes = plenty) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "codevisor-storage-mover-")))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const root = join(folder, "home/codevisor")
  const usb = join(folder, "usb/codevisor")
  mkdirSync(join(root, "repos"), { recursive: true })
  mkdirSync(join(folder, "usb"))
  writeFileSync(join(root, "repos/readme"), "first")

  const steps: string[] = []
  const explanations: PauseForMove[] = []
  const resumed = Promise.withResolvers<void>()
  const failed = Promise.withResolvers<string>()
  const journal: StorageJournal = overrides.journal ?? makeMemoryStorageJournal()
  const idle = idleRestartCoordinator()
  const disks: ReadonlyArray<StorageDisk> = [
    { id: "home", name: "Macintosh HD", kind: "internal", folder: root, freeBytes },
    { id: "usb", name: "USB", kind: "external", folder: usb, freeBytes }
  ]
  const mover = makeStorageMover({
    root,
    files: makeStorageFiles(root, runCopyJob),
    journal,
    disks: () => Promise.resolve(disks),
    restart: {
      ...idle,
      begin: () => {
        steps.push("pause")
        return idle.begin()
      },
      cancel: () => {
        steps.push("resume")
        resumed.resolve()
        return idle.cancel()
      }
    },
    whileRunnerStopped: async (work) => {
      steps.push("stop runner")
      const result = await work()
      steps.push("start runner")
      return result
    },
    explainPause: (move) => explanations.push(move),
    untilQuiet: () => Promise.resolve(),
    log: failed.resolve,
    ...overrides
  })
  onTestFinished(() => mover.close())
  const settled = async (): Promise<void> => {
    await resumed.promise
    await mover.close()
  }
  return { root, usb, disks, mover, journal, steps, explanations, settled, failed: failed.promise }
}

const makeFailingMachine = (message: string, beforeFailing: () => void = () => undefined) => {
  const { root, disks } = makeMachine()
  const files = {
    ...makeStorageFiles(root, runCopyJob),
    copy: () => {
      beforeFailing()
      return Promise.reject(new Error(message))
    }
  }
  return { ...makeMachine({ files }), files, disks }
}

const contents = (path: string): string => readFileSync(path, "utf8")

describe("moving storage", () => {
  it("copies while chats work, pauses them for the switch, and keeps the same path", async () => {
    let root = ""
    const machine = makeMachine({
      untilQuiet: () => {
        writeFileSync(join(root, "repos/readme"), "edited while copying")
        writeFileSync(join(root, "repos/new"), "added while copying")
        return Promise.resolve()
      }
    })
    root = machine.root

    await machine.mover.move("usb")
    await machine.settled()

    expect(machine.steps).toEqual(["pause", "stop runner", "start runner", "resume"])
    expect(machine.explanations).toEqual([{ root, from: root, to: machine.usb, completed: true }])
    expect(storagePlace(root)).toEqual({ folder: machine.usb, linked: true, connected: true })
    expect(contents(join(root, "repos/readme"))).toBe("edited while copying")
    expect(contents(join(root, "repos/new"))).toBe("added while copying")
    expect(existsSync(`${root}.moved`)).toBe(false)
    expect(machine.journal.read()).toBeUndefined()
    expect(await machine.mover.state()).toMatchObject({ diskId: "usb", connected: true })
  })

  it("moves everything back", async () => {
    const machine = makeMachine()
    mkdirSync(incomingFolder(machine.usb))
    writeFileSync(join(incomingFolder(machine.usb), "file"), "on usb")
    await switchStorage({ root: machine.root, destination: machine.usb })
    rmSync(`${machine.root}.moved`, { recursive: true })

    await machine.mover.move("home")
    await machine.settled()

    expect(storagePlace(machine.root).linked).toBe(false)
    expect(contents(join(machine.root, "file"))).toBe("on usb")
    expect(await machine.mover.state()).toMatchObject({ diskId: "home" })
  })

  it("puts nothing on the disk when it is cancelled", async () => {
    const copied = Promise.withResolvers<void>()
    const machine = makeMachine({
      untilQuiet: (signal) => {
        copied.resolve()
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("cancelled")))
        })
      }
    })
    await machine.mover.move("usb")
    await copied.promise

    await machine.mover.cancel()

    expect(existsSync(incomingFolder(machine.usb))).toBe(false)
    expect(contents(join(machine.root, "repos/readme"))).toBe("first")
    expect(machine.steps).toEqual([])
    const state = await machine.mover.state()
    expect(state).toMatchObject({ diskId: "home" })
    expect(state.failure).toBeUndefined()
  })

  it("picks up where it left off after the server restarts", async () => {
    const copied = Promise.withResolvers<void>()
    const journal = makeMemoryStorageJournal()
    const machine = makeMachine({
      journal,
      untilQuiet: (signal) => {
        copied.resolve()
        if (journal.read() !== undefined && signal.aborted) return Promise.resolve()
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("closing")))
        })
      }
    })
    await machine.mover.move("usb")
    await copied.promise
    await machine.mover.close()
    expect(contents(join(incomingFolder(machine.usb), "repos/readme"))).toBe("first")

    const resumed = Promise.withResolvers<void>()
    const idle = idleRestartCoordinator()
    const restarted = makeStorageMover({
      root: machine.root,
      files: makeStorageFiles(machine.root, runCopyJob),
      journal,
      disks: async () => (await machine.mover.state()).disks,
      restart: {
        ...idle,
        cancel: () => {
          resumed.resolve()
          return idle.cancel()
        }
      },
      whileRunnerStopped: (work) => work(),
      explainPause: () => undefined,
      untilQuiet: () => Promise.resolve(),
      log: () => undefined
    })
    restarted.resume()
    await resumed.promise
    await restarted.close()

    expect(storagePlace(machine.root).folder).toBe(machine.usb)
    expect(contents(join(machine.root, "repos/readme"))).toBe("first")
  })

  it("keeps everything in place and lets chats continue when the switch fails", async () => {
    const machine = makeMachine({
      whileRunnerStopped: () => Promise.reject(new Error("The runner didn’t stop"))
    })

    await machine.mover.move("usb")
    await machine.failed
    await machine.mover.close()

    expect(machine.steps).toEqual(["pause", "resume"])
    expect(machine.explanations).toMatchObject([{ completed: false }])
    expect(contents(join(machine.root, "repos/readme"))).toBe("first")
    expect(existsSync(incomingFolder(machine.usb))).toBe(false)
    expect(await machine.mover.state()).toMatchObject({
      diskId: "home",
      failure: "The runner didn’t stop"
    })
  })

  it("says when the disk is too small", async () => {
    const machine = makeMachine({}, 3)

    await machine.mover.move("usb")
    await machine.failed
    await machine.mover.close()

    const { failure } = await machine.mover.state()
    expect(failure).toContain("“USB” doesn’t have enough space")
  })

  it("says in plain words that the disk filled up while copying", async () => {
    const machine = makeFailingMachine("ENOSPC: no space left on device, copyfile '/a' -> '/b'")

    await machine.mover.move("usb")
    await machine.failed
    await machine.mover.close()

    expect(await machine.mover.state()).toMatchObject({
      diskId: "home",
      failure: "“USB” ran out of space."
    })
  })

  it("says that the disk was pulled while copying", async () => {
    let isPlugged = true
    const machine = makeFailingMachine("ENOENT: no such file or directory, open '/b'", () => {
      isPlugged = false
    })
    const unplugged = makeMachine({
      files: machine.files,
      disks: () => Promise.resolve(machine.disks.filter(({ id }) => isPlugged || id === "home"))
    })

    await unplugged.mover.move("usb")
    await unplugged.failed
    await unplugged.mover.close()

    expect((await unplugged.mover.state()).failure).toBe("“USB” was disconnected.")
  })

  it("never switches to the folder a pulled disk leaves behind", async () => {
    let isPlugged = true
    const { disks } = makeMachine()
    const machine = makeMachine({
      disks: () => Promise.resolve(disks.filter(({ id }) => isPlugged || id === "home")),
      untilQuiet: () => {
        isPlugged = false
        return Promise.resolve()
      }
    })

    await machine.mover.move("usb")
    await machine.failed
    await machine.mover.close()

    expect((await machine.mover.state()).failure).toBe("“USB” was disconnected.")
    expect(storagePlace(machine.root)).toMatchObject({ linked: false })
    expect(contents(join(machine.root, "repos/readme"))).toBe("first")
    expect(existsSync(incomingFolder(machine.usb))).toBe(false)
  })

  it("won't take over a folder it didn't make", async () => {
    const machine = makeMachine()
    mkdirSync(machine.usb)

    await expect(machine.mover.move("usb")).rejects.toMatchObject({ status: 409 })
  })

  it("won't move away from an unplugged disk", async () => {
    const machine = makeMachine()
    mkdirSync(incomingFolder(machine.usb))
    await switchStorage({ root: machine.root, destination: machine.usb })
    rmSync(machine.usb, { recursive: true })

    await expect(machine.mover.move("home")).rejects.toMatchObject({
      message: "Connect “USB” first."
    })
    expect(await machine.mover.state()).toMatchObject({ diskId: "usb", connected: false })
  })
})
