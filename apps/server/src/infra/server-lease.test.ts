import { spawn, type ChildProcess } from "node:child_process"
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { acquireServerLease } from "./server-lease.js"

const require = createRequire(import.meta.url)
const temporaryDirectories: string[] = []
const children: ChildProcess[] = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill("SIGCONT")
    child.kill("SIGKILL")
  }
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe("server lease", () => {
  it("allows only one server to own a database", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codevisor-server-lease-"))
    temporaryDirectories.push(directory)
    const databasePath = join(directory, "codevisor.sqlite")
    const first = await acquireServerLease(databasePath, {
      bootId: "boot-a",
      appOwned: true,
      pid: 42,
      now: () => new Date("2026-07-23T00:00:00.000Z")
    })

    await expect(
      acquireServerLease(databasePath, { bootId: "boot-b", appOwned: true })
    ).rejects.toThrow(/pid 42, boot boot-a/)

    await first.release()
    const second = await acquireServerLease(databasePath, {
      bootId: "boot-b",
      appOwned: false
    })
    await second.release()
  })

  it("publishes boot-scoped owner metadata for diagnostics", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codevisor-server-lease-"))
    temporaryDirectories.push(directory)
    const databasePath = join(directory, "codevisor.sqlite")
    const lease = await acquireServerLease(databasePath, {
      bootId: "diagnostic-boot",
      appOwned: true,
      pid: 81,
      now: () => new Date("2026-07-23T01:02:03.000Z")
    })

    await expect(
      readFile(`${databasePath}.server-owner.json`, "utf8").then(JSON.parse)
    ).resolves.toMatchObject({
      bootId: "diagnostic-boot",
      pid: 81,
      databasePath,
      appOwned: true,
      startedAt: "2026-07-23T01:02:03.000Z"
    })

    await lease.release()
  })

  it("recovers when diagnostics metadata is missing or malformed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codevisor-server-lease-"))
    temporaryDirectories.push(directory)
    const databasePath = join(directory, "codevisor.sqlite")
    const metadataPath = `${databasePath}.server-owner.json`
    const first = await acquireServerLease(databasePath, {
      bootId: "boot-without-metadata",
      appOwned: true
    })

    await rm(metadataPath)
    await expect(
      acquireServerLease(databasePath, { bootId: "contender", appOwned: false })
    ).rejects.toThrow(`Another Codevisor server owns ${databasePath}`)
    await first.release()

    const second = await acquireServerLease(databasePath, {
      bootId: "boot-with-malformed-metadata",
      appOwned: true
    })
    await writeFile(metadataPath, "{}\n", "utf8")
    await expect(
      acquireServerLease(databasePath, { bootId: "contender", appOwned: false })
    ).rejects.toThrow(/an unknown process/)
    await second.release()
  })

  it("treats a repeated release as a no-op", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codevisor-server-lease-"))
    temporaryDirectories.push(directory)
    const lease = await acquireServerLease(join(directory, "codevisor.sqlite"), {
      bootId: "replacement-boot",
      appOwned: true,
      waitForOwnership: true
    })

    await lease.release()
    await lease.release()
  })
})

const holdOwnership = async (databasePath: string): Promise<ChildProcess> => {
  const script = `
    const Database = require(${JSON.stringify(require.resolve("better-sqlite3"))})
    const { mkdirSync, writeFileSync } = require("node:fs")
    const [databasePath] = process.argv.slice(1)
    const ownership = new Database(databasePath + ".server-lock", { timeout: 0 })
    ownership.exec("begin exclusive")
    mkdirSync(databasePath + ".lock", { recursive: true })
    writeFileSync(databasePath + ".server-owner.json", JSON.stringify({ bootId: "held", pid: process.pid, databasePath }))
    console.log("owned")
    setInterval(() => undefined, 1000)
  `
  const child = spawn(process.execPath, ["-e", script, databasePath])
  children.push(child)
  await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()))
  return child
}

const exited = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => child.once("exit", () => resolve()))

describe("server lease ownership", () => {
  it("stays with an owner that is alive but frozen, however stale its lock looks", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codevisor-server-lease-"))
    temporaryDirectories.push(directory)
    const databasePath = join(directory, "codevisor.sqlite")
    const owner = await holdOwnership(databasePath)
    owner.kill("SIGSTOP")
    const longAgo = new Date(Date.now() - 30_000)
    await utimes(`${databasePath}.lock`, longAgo, longAgo)

    await expect(
      acquireServerLease(databasePath, { bootId: "contender", appOwned: false })
    ).rejects.toThrow(`pid ${String(owner.pid)}, boot held`)

    owner.kill("SIGCONT")
  })

  it("replaces an owner that has died without waiting for its lock to age", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codevisor-server-lease-"))
    temporaryDirectories.push(directory)
    const databasePath = join(directory, "codevisor.sqlite")
    const owner = await holdOwnership(databasePath)
    owner.kill("SIGKILL")
    await exited(owner)

    const started = performance.now()
    const lease = await acquireServerLease(databasePath, {
      bootId: "replacement",
      appOwned: true,
      waitForOwnership: true
    })

    expect(performance.now() - started).toBeLessThan(2_000)
    expect(lease.owner.bootId).toBe("replacement")
    await lease.release()
  })

  it("tells its owner when another server takes over or its lock file is replaced", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codevisor-server-lease-"))
    temporaryDirectories.push(directory)
    const databasePath = join(directory, "codevisor.sqlite")
    const reasons: string[] = []
    const lease = await acquireServerLease(databasePath, {
      bootId: "owner",
      appOwned: false,
      onLost: (reason) => reasons.push(reason),
      checkIntervalMilliseconds: 20
    })

    await writeFile(
      `${databasePath}.server-owner.json`,
      JSON.stringify({ bootId: "intruder", pid: 1, databasePath }),
      "utf8"
    )
    await vi.waitFor(() => expect(reasons).toHaveLength(1))
    expect(reasons[0]).toMatch(/another server \(pid 1, boot intruder\) took it over/)
    await lease.release()

    const replaced: string[] = []
    const second = await acquireServerLease(databasePath, {
      bootId: "second",
      appOwned: false,
      onLost: (reason) => replaced.push(reason),
      checkIntervalMilliseconds: 20
    })
    await rm(`${databasePath}.server-lock`)
    await writeFile(`${databasePath}.server-lock`, "", "utf8")
    await vi.waitFor(() =>
      expect(replaced).toEqual(["its ownership lock file was removed or replaced"])
    )
    await second.release()
  })
})
