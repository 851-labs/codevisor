import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { guardIn, handToGuard, readGuardedOutcome, type GuardedUpdate } from "./update-guard.js"

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codevisor-update-guard-"))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const guardThat = (does: string): string => {
  const guard = join(root, "codevisor-update")
  writeFileSync(guard, `#!/bin/sh\n${does}\n`)
  chmodSync(guard, 0o755)
  return guard
}

const update = (guard: string, changes: Partial<GuardedUpdate> = {}): GuardedUpdate => ({
  guard,
  installRoot: "/opt/codevisor",
  dataDir: join(root, "data"),
  databasePath: join(root, "data", "codevisor-server.sqlite"),
  oldBuild: 7,
  newBuild: 8,
  restart: { kind: "handoff" },
  serveArgs: ["--port", "49361"],
  ...changes
})

const writeRecord = (state: unknown): void => {
  mkdirSync(join(root, "data", "update"), { recursive: true })
  const record = { new_build: 8, since_ms: Date.UTC(2027, 0, 1), state }
  writeFileSync(join(root, "data", "update", "update.json"), JSON.stringify(record))
}

describe.skipIf(process.platform === "win32")("handToGuard", () => {
  it("asks the guard to exchange the two folders once this server has ended", async () => {
    await handToGuard(update(guardThat('[ "$1" = prepare ] && cp "$2" "$3"')))

    const plan = JSON.parse(readFileSync(join(root, "data", "update", "update.json"), "utf8"))
    expect(plan).toMatchObject({
      old_build: 7,
      new_build: 8,
      place: { folder: { path: "/opt/codevisor" } },
      staged: "/opt/codevisor.next",
      old_process: process.pid,
      state: "waiting_for_exit",
      runs: {
        program: {
          path: "bin/node",
          args: ["/opt/codevisor/main.js", "serve", "--port", "49361"]
        }
      }
    })
    expect(plan.databases.map((database: { path: string }) => database.path)).toEqual([
      join(root, "data", "codevisor-server.sqlite")
    ])
  })

  it("names the service when systemd runs the server", async () => {
    const restart = {
      kind: "systemd",
      unit: "codevisor-server.service",
      userManager: true
    } as const
    await handToGuard(update(guardThat('cp "$2" "$3"'), { restart }))

    const plan = JSON.parse(readFileSync(join(root, "data", "update", "update.json"), "utf8"))
    expect(plan.runs).toEqual({ unit: { name: "codevisor-server.service", is_system: false } })
  })

  it("tells why this version couldn't be kept", async () => {
    const guard = guardThat("echo 'The disk is too full' >&2; exit 1")
    await expect(handToGuard(update(guard))).rejects.toThrow(
      /did not update\. The disk is too full$/
    )
  })
})

describe("guardIn", () => {
  it("finds the guard that a version brings, and nothing in one without", () => {
    expect(guardIn(root)).toBeUndefined()
    mkdirSync(join(root, "libexec"))
    writeFileSync(join(root, "libexec", "codevisor-update"), "")
    expect(guardIn(root)).toBe(join(root, "libexec", "codevisor-update"))
  })
})

describe("readGuardedOutcome", () => {
  it.each([
    [{ restored: { why: "crashed" } }, "cameBack"],
    [{ restored: { why: "asked" } }, "wentBack"],
    [{ restore_failed: { why: "silent" } }, "cameBack"],
    [{ not_installed: { why: "still_running" } }, "neverInstalled"]
  ])("knows that %j ended as %s", (state, kind) => {
    writeRecord(state)
    expect(readGuardedOutcome(join(root, "data"))).toEqual({
      kind,
      build: 8,
      at: "2027-01-01T00:00:00.000Z"
    })
  })

  it.each(["healthy", "swapping", { starting: { starts: 1 } }])(
    "takes %j for no failure",
    (state) => {
      writeRecord(state)
      expect(readGuardedOutcome(join(root, "data"))).toBeUndefined()
    }
  )

  it("is nothing without a record that can be read", () => {
    expect(readGuardedOutcome(join(root, "data"))).toBeUndefined()
    mkdirSync(join(root, "data", "update"), { recursive: true })
    writeFileSync(join(root, "data", "update", "update.json"), "half a rec")
    expect(readGuardedOutcome(join(root, "data"))).toBeUndefined()
  })
})
