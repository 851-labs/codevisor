import assert from "node:assert/strict"
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { test } from "node:test"

import { acceptsManagedBoot, managedRecord } from "./managed-record.mjs"
import { acceptsBoot, worktreeRecord } from "./records.mjs"

const posixOnly = { skip: process.platform === "win32" }
const boot = { pid: 4271, bootId: "94CB3FEB-0914-4CD2-85D5-D3BFCB08F49A" }
const address = { ...boot, port: 51238 }
const health = {
  ok: true,
  database: "ready",
  git: "ready",
  appOwned: true,
  serviceManaged: true,
  processId: boot.pid,
  bootId: boot.bootId,
  buildNumber: 123,
  sourceRevision: "a".repeat(40),
  version: "1.2.3"
}
const info = {
  kind: "local",
  id: "machine-local",
  machineId: "local",
  name: "Local Mac",
  platform: "darwin",
  arch: "arm64",
  bindHost: "0.0.0.0",
  version: "1.2.3"
}

function fixture(t, probe = () => true) {
  const temp = mkdtempSync(join(tmpdir(), "blood-managed-"))
  t.after(() => rmSync(temp, { force: true, recursive: true }))
  t.mock.method(process, "kill", probe)

  const home = join(realpathSync.native(temp), "home")
  const root = join(home, ".codevisor")
  const data = join(root, "data")
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const databasePath = join(data, "codevisor-server.sqlite")
  const files = {
    port: join(data, "server-port.json"),
    startup: join(data, "server-startup.json"),
    owner: databasePath + ".server-owner.json"
  }
  const startup = {
    ...boot,
    version: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:02.000Z",
    elapsedMs: 2000,
    stage: "ready",
    completed: 6,
    total: 7,
    state: "ready"
  }
  const owner = { ...boot, databasePath, appOwned: true, startedAt: "2026-01-01T00:00:01.000Z" }

  function publish(patch = {}) {
    for (const [key, value] of Object.entries({ port: address, startup, owner })) {
      const mode = key === "owner" ? 0o644 : 0o600
      const record = { ...value, ...patch[key] }
      writeFileSync(files[key], JSON.stringify(record) + "\n", { mode })
    }
  }
  publish()
  return { home, root, data, files, publish }
}

function redirect(path) {
  const target = path + "-target"
  renameSync(path, target)
  symlinkSync(target, path)
  return target
}

test("accepts a nondefault port with production directory and lease modes", posixOnly, (t) => {
  const { home, root, data, files, publish } = fixture(t)
  publish({ port: { extra: "ignored" } })
  for (const path of [home, root, data]) chmodSync(path, 0o755)
  for (const mode of [0o600, 0o640, 0o644]) {
    chmodSync(files.owner, mode)
    assert.deepEqual(managedRecord(home), address)
  }
})

test("requires all three managed records", posixOnly, (t) => {
  const { home, files, publish } = fixture(t)
  for (const path of Object.values(files)) {
    unlinkSync(path)
    assert.throws(() => managedRecord(home), { code: "ENOENT" })
    publish()
  }
})

test("never substitutes a ready worktree for missing managed records", posixOnly, (t) => {
  const { home, root, publish } = fixture(t)
  const worktree = join(home, "tmp", ".codevisor")
  const databasePath = join(worktree, "data", "codevisor-server.sqlite")
  publish({ owner: { appOwned: false, databasePath } })
  mkdirSync(join(home, "tmp"))
  renameSync(root, worktree)

  assert.deepEqual(worktreeRecord(home), address)
  assert.throws(() => managedRecord(home), { code: "ENOENT" })
})

test("rejects invalid addresses even when all three records agree on the boot", posixOnly, (t) => {
  const { home, publish } = fixture(t)
  for (const port of [0, 65536, 12.5, "51238"]) {
    publish({ port: { port } })
    assert.throws(() => managedRecord(home))
  }
  for (const patch of [
    { pid: 0 },
    { pid: 1 },
    { pid: -2 },
    { pid: 3.5 },
    { pid: 2147483648 },
    { pid: "4271" },
    { bootId: "" },
    { bootId: "../other" },
    { bootId: "b".repeat(129) }
  ]) {
    publish({ port: patch, startup: patch, owner: patch })
    assert.throws(() => managedRecord(home))
  }
})

test("rejects other boots, unfinished startups and foreign or unmanaged leases", posixOnly, (t) => {
  const { home, publish } = fixture(t)
  for (const startup of [
    { pid: 4272 },
    { bootId: "other" },
    { version: 2 },
    { version: "1" },
    { stage: "checkingHealth" },
    { state: "starting" },
    { state: "failed" },
    { pid: 4272, bootId: "other", stage: "acquiringDatabase", state: "failed" }
  ]) {
    publish({ startup })
    assert.throws(() => managedRecord(home))
  }
  for (const owner of [
    { pid: 4272 },
    { bootId: "other" },
    { appOwned: false },
    { appOwned: "true" },
    { databasePath: join(home, "tmp", ".codevisor", "data", "codevisor-server.sqlite") }
  ]) {
    publish({ owner })
    assert.throws(() => managedRecord(home))
  }
})

test("a dead database contender cannot displace a live managed server", posixOnly, (t) => {
  const probes = []
  let error = "ESRCH"
  const { home, publish } = fixture(t, (pid, signal) => {
    probes.push([pid, signal])
    if (pid === boot.pid) return true
    throw Object.assign(new Error(error), { code: error })
  })
  const startup = { pid: 4272, bootId: "second-boot", stage: "acquiringDatabase", state: "failed" }
  publish({ startup })
  assert.deepEqual(managedRecord(home), address)
  assert.deepEqual(probes, [
    [4272, 0],
    [boot.pid, 0]
  ])
  assert.equal(acceptsManagedBoot(address, health, info), true)
  assert.equal(acceptsManagedBoot(address, { ...health, bootId: startup.bootId }, info), false)
  error = "EPERM"
  assert.throws(() => managedRecord(home))
  error = "ESRCH"
  for (const patch of [
    { bootId: boot.bootId },
    { pid: 1 },
    { pid: boot.pid },
    { version: 2 },
    { state: "starting" },
    { stage: "ready" }
  ]) {
    publish({ startup: { ...startup, ...patch } })
    assert.throws(() => managedRecord(home))
  }
  publish({ startup, owner: { bootId: startup.bootId } })
  assert.throws(() => managedRecord(home))
})

for (const code of ["ESRCH", "EPERM"]) {
  test(`rejects a matching lease when the PID probe returns ${code}`, posixOnly, (t) => {
    const { home } = fixture(t, (pid, signal) => {
      assert.equal(pid, boot.pid)
      assert.equal(signal, 0)
      throw Object.assign(new Error(code), { code })
    })
    assert.throws(() => managedRecord(home), { code })
  })
}

test("rejects a lease released while checking the process", posixOnly, (t) => {
  const { home, files } = fixture(t, () => {
    unlinkSync(files.owner)
    return true
  })
  assert.throws(() => managedRecord(home), { code: "ENOENT" })
})

for (const key of ["port", "startup", "owner"]) {
  test(`rejects an identical atomic replacement of the ${key} record`, posixOnly, (t) => {
    const { home, files } = fixture(t, () => {
      const path = files[key]
      const replacement = path + ".new"
      copyFileSync(path, replacement)
      renameSync(replacement, path)
      return true
    })
    assert.throws(() => managedRecord(home), /Managed server record changed/)
  })
}

for (const key of ["home", "root", "data"]) {
  test(`rejects a symlink to the original ${key} during the PID probe`, posixOnly, (t) => {
    const location = fixture(t, () => {
      redirect(location[key])
      return true
    })
    assert.throws(() => managedRecord(location.home), /Untrusted managed server directory/)
  })
}

test("rejects a different trusted .codevisor directory holding the same data", posixOnly, (t) => {
  const { home, root, data } = fixture(t, () => {
    const previous = root + "-previous"
    renameSync(root, previous)
    mkdirSync(root, { mode: 0o700 })
    renameSync(join(previous, "data"), data)
    return true
  })
  assert.throws(() => managedRecord(home), /Managed server directory changed/)
})

test("rejects a directory opened to other writers during the PID probe", posixOnly, (t) => {
  const { home, data } = fixture(t, () => {
    chmodSync(data, 0o777)
    return true
  })
  assert.throws(() => managedRecord(home), /Untrusted managed server directory/)
})

test("allows unrelated entries to appear in the same trusted directory", posixOnly, (t) => {
  const { home, data } = fixture(t, () => {
    mkdirSync(join(data, "unrelated"))
    return true
  })
  assert.deepEqual(managedRecord(home), address)
})

test("requires a canonical home and rejects links at every level", posixOnly, (t) => {
  const { home, root, data, files } = fixture(t)
  for (const alias of [relative(process.cwd(), home), home + "/.", root + "/.."]) {
    assert.throws(() => managedRecord(alias))
  }
  for (const path of [home, root, data, ...Object.values(files)]) {
    const target = redirect(path)
    assert.throws(() => managedRecord(home))
    unlinkSync(path)
    renameSync(target, path)
  }
})

test("requires trusted directories, private checkpoints and a protected owner", posixOnly, (t) => {
  const { home, root, data, files } = fixture(t)
  for (const path of [home, root, data, ...Object.values(files)]) {
    const mode = statSync(path).mode & 0o777
    for (const write of [0o020, 0o002]) {
      chmodSync(path, mode | write)
      assert.throws(() => managedRecord(home))
    }
    chmodSync(path, mode)
  }
  for (const path of [files.port, files.startup]) {
    chmodSync(path, 0o644)
    assert.throws(() => managedRecord(home))
    chmodSync(path, 0o600)
  }
  const otherUser = process.geteuid() + 1
  t.mock.method(process, "geteuid", () => otherUser)
  assert.throws(() => managedRecord(home))
})

test("requires single-link regular files containing JSON for every record", posixOnly, (t) => {
  const { home, files, publish } = fixture(t)
  for (const path of Object.values(files)) {
    const link = path + "-link"
    linkSync(path, link)
    assert.throws(() => managedRecord(home))
    unlinkSync(link)

    unlinkSync(path)
    mkdirSync(path)
    assert.throws(() => managedRecord(home))
    rmSync(path, { recursive: true })
    publish()

    writeFileSync(path, "{")
    assert.throws(() => managedRecord(home))
    publish()
  }
})

test("rejects malformed UTF-8 even in ignored JSON strings", posixOnly, (t) => {
  const { home, files, publish } = fixture(t)
  const prefix = Buffer.from('{"ignored":"\xff",', "latin1")
  for (const path of Object.values(files)) {
    const rest = readFileSync(path).subarray(1)
    writeFileSync(path, Buffer.concat([prefix, rest]))
    assert.throws(() => managedRecord(home), { code: "ERR_ENCODING_INVALID_ENCODED_DATA" })
    publish()
  }
})

test("accepts exactly 16,384 bytes per record and rejects one byte more", posixOnly, (t) => {
  const { home, files, publish } = fixture(t)
  const limit = 16_384
  for (const path of Object.values(files)) {
    appendFileSync(path, " ".repeat(limit - statSync(path).size))
    assert.deepEqual(managedRecord(home), address)
    appendFileSync(path, " ")
    assert.throws(() => managedRecord(home), /Untrusted managed server record/)
    publish()
  }
})

test("managed and worktree health checks admit distinct local services", () => {
  const development = { ...health, appOwned: false, serviceManaged: false }
  assert.equal(acceptsManagedBoot(address, health, info), true)
  assert.equal(acceptsBoot(address, health, info), false)
  assert.equal(acceptsManagedBoot(address, development, info), false)
  assert.equal(acceptsBoot(address, development, info), true)
})

test("managed health requires both ownership flags to be true", () => {
  for (const flag of ["serviceManaged", "appOwned"]) {
    for (const value of [false, undefined, null, 1, "true"]) {
      assert.equal(acceptsManagedBoot(address, { ...health, [flag]: value }, info), false)
    }
  }
})

test("matching versions must be nonempty, trimmed strings", () => {
  for (const version of [undefined, null, 123, true, "", " \t\n", " 1.2.3", "1.2.3 "]) {
    const response = { ...health, version }
    assert.equal(acceptsManagedBoot(address, response, { ...info, version }), false)
  }
})

test("managed health must match a ready boot and local machine identity", () => {
  for (const patch of [
    { ok: false },
    { database: "migrating" },
    { processId: 4272 },
    { bootId: "other" },
    { version: "older" }
  ]) {
    assert.equal(acceptsManagedBoot(address, { ...health, ...patch }, info), false)
  }
  for (const patch of [
    { kind: "remote" },
    { platform: "linux" },
    { id: "../other" },
    { machineId: "" }
  ]) {
    assert.equal(acceptsManagedBoot(address, health, { ...info, ...patch }), false)
  }
  assert.equal(acceptsManagedBoot({ ...address, port: 0 }, health, info), false)
})
