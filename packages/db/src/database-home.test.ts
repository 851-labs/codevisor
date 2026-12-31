import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { DiskHost } from "@codevisor/worktrees"
import Database from "better-sqlite3"
import { describe, expect, it, onTestFinished } from "vitest"

import { openDatabaseHome } from "./database-home.js"
import { saveDatabase } from "./database-save.js"
import { makeDatabase } from "./index.js"
import { run } from "./test-support.js"

const lots = 1024 ** 4

const machine = ({ type = "fuse.mfs", freeBytes = lots } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-home-"))
  onTestFinished(() => rmSync(root, { force: true, recursive: true }))
  const network = join(root, "workspace")
  const machineFolder = join(root, "opt")
  mkdirSync(network)
  mkdirSync(machineFolder)

  const host: DiskHost = {
    platform: "linux",
    mounts: async () => [
      { path: "/", type: "overlay", options: [] },
      { path: network, type, options: [] }
    ],
    isWritable: async (path) => existsSync(path),
    freeBytes: async () => freeBytes,
    startupDiskName: async () => "Machine Disk"
  }
  const lines: string[] = []
  const path = join(network, "server.sqlite")
  return {
    path,
    lines,
    machineFolder,
    open: () => openDatabaseHome(path, { machineFolder, host, log: (line) => lines.push(line) }),
    wipeMachineDisk: () => {
      rmSync(machineFolder, { recursive: true })
      mkdirSync(machineFolder)
    }
  }
}

const write = (filename: string, value: string): void => {
  const sqlite = new Database(filename)
  sqlite.pragma("journal_mode = WAL")
  sqlite.exec("create table if not exists notes (value text)")
  sqlite.prepare("insert into notes values (?)").run(value)
  sqlite.close()
}

const notes = (filename: string): ReadonlyArray<unknown> => {
  const sqlite = new Database(filename, { readonly: true })
  try {
    return sqlite.prepare("select value from notes").pluck().all()
  } finally {
    sqlite.close()
  }
}

const savedHome = async (home: { filename: string; savedCopy?: string }) => {
  const places = { filename: home.filename, savedCopy: home.savedCopy ?? "" }
  await saveDatabase(places)
  return places
}

describe("openDatabaseHome", () => {
  it("moves a database off a network disk and keeps using it there", async () => {
    const { path, machineFolder, open } = machine()
    write(path, "before")

    const home = await open()
    write(home.filename, "after")

    expect(home.savedCopy).toBe(path)
    expect(home.filename.startsWith(machineFolder)).toBe(true)
    expect(notes((await open()).filename)).toEqual(["before", "after"])
    expect(notes(path)).toEqual(["before"])
  })

  it("brings back the saved copy after the machine's disk is wiped", async () => {
    const { open, wipeMachineDisk } = machine()
    const home = await open()
    write(home.filename, "saved")
    await savedHome(home)
    write(home.filename, "lost")

    wipeMachineDisk()

    expect(notes((await open()).filename)).toEqual(["saved"])
  })

  it("keeps newer writes when only the save finished before a restart", async () => {
    const { open } = machine()
    const home = await open()
    write(home.filename, "first")
    await savedHome(home)
    write(home.filename, "second")
    await savedHome(home)
    write(home.filename, "third")

    expect(notes((await open()).filename)).toEqual(["first", "second", "third"])
  })

  it("follows a version that kept writing to the network disk", async () => {
    const { path, open } = machine()
    const home = await open()
    write(home.filename, "shared")
    await savedHome(home)

    write(path, "older version")
    utimesSync(path, 1_700_000_000, 1_700_000_000)

    expect(notes((await open()).filename)).toEqual(["shared", "older version"])
  })

  it("includes writes still in the network database's log", async () => {
    const { path, open } = machine()
    const killed = new Database(path)
    killed.pragma("journal_mode = WAL")
    killed.exec("create table notes (value text); insert into notes values ('logged')")
    const reader = new Database(path)
    reader.prepare("select value from notes").all()
    onTestFinished(() => void reader.close())
    killed.close()

    await expect(open()).resolves.toMatchObject({ filename: path })
    reader.close()
    write(path, "closed")

    const home = await open()
    expect(home.savedCopy).toBe(path)
    expect(notes(home.filename)).toEqual(["logged", "closed"])
  })

  it("stays on the network disk when the machine's disk is short of space", async () => {
    const { path, lines, open } = machine({ freeBytes: 1024 })
    write(path, "here")

    expect(await open()).toEqual({ filename: path })
    expect(lines).toHaveLength(1)
  })

  it("leaves a database alone that isn't on a network disk", async () => {
    const { path, machineFolder, open } = machine({ type: "ext4" })
    write(path, "here")

    expect(await open()).toEqual({ filename: path })
    expect(readdirSync(machineFolder)).toEqual([])
  })

  it("makes devices reload instead of missing what a restore lost", async () => {
    const { open, wipeMachineDisk } = machine()
    const home = await open()
    const before = await run(makeDatabase({ filename: home.filename, serverId: "server" }))
    await run(before.setMachineSetting("setting", "value"))
    await savedHome(home)
    const cursor = (await run(before.readSyncBatch(0))).cursor + 50
    await run(before.close)

    wipeMachineDisk()

    const after = await run(makeDatabase({ filename: (await open()).filename, serverId: "server" }))
    onTestFinished(() => run(after.close))
    const batch = await run(after.readSyncBatch(cursor))
    expect(batch.requiresSnapshot).toBe(true)
    expect((await run(after.readSyncBatch(batch.cursor))).requiresSnapshot).toBe(false)
  })
})
