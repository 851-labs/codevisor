import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { makeDatabase, type CodevisorDatabaseService } from "@codevisor/db"
import { Effect } from "effect"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { processShutdown } from "./infra/shutdown-hooks.js"
import { makeSelfUpdater } from "./serve-self-updater.js"

const KEEPS_ALL = 'cp "$2" "$3"'
const HAS_NO_ROOM = "echo 'The disk is too full' >&2; exit 1"

describe.skipIf(process.platform === "win32")("an update that brings a guard", () => {
  let root: string
  let installRoot: string
  let dataDir: string
  let archive: Buffer
  let db: CodevisorDatabaseService
  let started: string | undefined
  let exit: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "codevisor-guarded-"))
    installRoot = join(root, "codevisor")
    dataDir = join(root, "data")
    mkdirSync(dataDir)
    writeRuntime(installRoot, "1.0.0")
    started = process.argv[1]
    process.argv[1] = join(installRoot, "main.js")
    vi.stubEnv("INVOCATION_ID", "")
    exit = vi.spyOn(processShutdown, "exit").mockResolvedValue()
    db = await Effect.runPromise(makeDatabase({ filename: ":memory:", serverId: "guarded" }))
  })

  afterEach(async () => {
    process.argv[1] = started ?? ""
    await Effect.runPromise(db.close)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  const updater = () =>
    makeSelfUpdater({
      currentVersion: "1.0.0",
      currentBuildNumber: 7,
      db,
      dataDir,
      databasePath: join(dataDir, "codevisor-server.sqlite"),
      serveArgs: ["--port", "49361"],
      fetch: async (input) => {
        const url = input instanceof Request ? input.url : input.toString()
        return url.endsWith(".tar.gz") ? new Response(new Uint8Array(archive)) : manifest()
      }
    })

  const publish = (guard?: string): void => {
    const folder = join(root, "release")
    writeRuntime(folder, "2.0.0")
    if (guard !== undefined) writeProgram(join(folder, "libexec", "codevisor-update"), guard)
    const file = join(root, "release.tar.gz")
    execFileSync("tar", ["-czf", file, "-C", folder, "."])
    archive = readFileSync(file)
  }

  const installed = () => readFileSync(join(installRoot, "VERSION"), "utf8")
  const recordFile = () => join(dataDir, "update", "update.json")

  it("leaves the exchange to the guard and ends", async () => {
    publish(KEEPS_ALL)
    await updater().apply({ channel: "stable" })

    expect(installed()).toBe("1.0.0")
    expect(readFileSync(join(`${installRoot}.next`, "VERSION"), "utf8")).toBe("2.0.0")
    expect(JSON.parse(readFileSync(recordFile(), "utf8"))).toMatchObject({
      old_build: 7,
      new_build: 8
    })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
  })

  it("stays and says why when this version couldn't be kept", async () => {
    publish(HAS_NO_ROOM)
    const server = updater()
    await expect(server.apply({ channel: "stable" })).rejects.toThrow("The disk is too full")

    expect(installed()).toBe("1.0.0")
    expect(exit).not.toHaveBeenCalled()
    expect((await server.check()).lastApply).toMatchObject({ state: "failed" })
  })

  const comeBack = (why: string): void => {
    mkdirSync(dirname(recordFile()))
    const record = { new_build: 8, since_ms: Date.now(), state: { restored: { why } } }
    writeFileSync(recordFile(), JSON.stringify(record))
  }

  it("isn't offered again after it had to give its place back", async () => {
    comeBack("crashed")
    const info = await updater().check({ channel: "stable" })
    expect(info.updateAvailable).toBe(false)
    expect(info.lastApply?.message).toMatch(/did not work on this machine/)
  })

  it("isn't offered again or called a failure after somebody went back", async () => {
    comeBack("asked")
    const info = await updater().check({ channel: "stable" })
    expect(info.updateAvailable).toBe(false)
    expect(info.lastApply).toBeUndefined()
  })
})

const manifest = (): Response => {
  const archiveURL = "https://updates.example.test/server.tar.gz"
  const names = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]
  const targets = Object.fromEntries(names.map((name) => [name, { archiveURL }]))
  return new Response(JSON.stringify({ version: "2.0.0", buildNumber: 8, targets }))
}

const writeRuntime = (folder: string, version: string): void => {
  writeProgram(join(folder, "bin", "node"), "exit 0")
  writeFileSync(join(folder, "VERSION"), version)
  writeFileSync(join(folder, "main.js"), "")
}

const writeProgram = (path: string, does: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `#!/bin/sh\n${does}\n`)
  chmodSync(path, 0o755)
}
