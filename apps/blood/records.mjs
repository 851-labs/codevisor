import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"

export function validId(value) {
  return typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value)
}

export function validAddress(record) {
  return (
    Number.isInteger(record?.port) && record.port >= 1 && record.port <= 65535 && validBoot(record)
  )
}

function validBoot(record) {
  return (
    Number.isSafeInteger(record.pid) &&
    record.pid > 0 &&
    record.pid <= 2147483647 &&
    validId(record.bootId)
  )
}

export function acceptsBoot(record, health, info) {
  return health?.serviceManaged !== true && matchesReadyBoot(record, health, info)
}

export function matchesReadyBoot(record, health, info) {
  return (
    validAddress(record) &&
    health?.ok === true &&
    health.database === "ready" &&
    health.bootId === record.bootId &&
    health.processId === record.pid &&
    info?.kind === "local" &&
    validId(info.id) &&
    validId(info.machineId) &&
    Boolean(info.version) &&
    health.version === info.version
  )
}

export function worktreeRecord(repo) {
  let folder = repo
  for (const part of ["tmp", ".codevisor", "data"]) {
    folder = join(folder, part)
    if (!lstatSync(folder).isDirectory()) throw new Error("Invalid worktree data directory")
  }
  function record(name) {
    const path = join(folder, name)
    const meta = lstatSync(path)
    if (!meta.isFile() || meta.nlink !== 1 || meta.size > 16384)
      throw new Error("Invalid worktree startup file")
    return JSON.parse(readFileSync(path, "utf8"))
  }
  const port = record("server-port.json")
  const startup = record("server-startup.json")
  if (!validAddress(port)) throw new Error("Invalid worktree port record")
  if (sameBoot(port, startup)) return port
  if (!failedContender(startup) || !ownsDatabase(folder, port, record))
    throw new Error("Start this checkout with bun run dev first")
  return port
}

export function sameBoot(port, other) {
  return other.pid === port.pid && other.bootId === port.bootId
}

export function failedContender(startup) {
  if (startup.stage !== "acquiringDatabase" || startup.state !== "failed") return false
  if (!validBoot(startup)) return false
  try {
    process.kill(startup.pid, 0)
    return false
  } catch (error) {
    return error.code === "ESRCH"
  }
}

function ownsDatabase(folder, port, record) {
  const name = "codevisor-server.sqlite"
  const owner = record(name + ".server-owner.json")
  return (
    sameBoot(port, owner) && owner.databasePath === join(folder, name) && owner.appOwned === false
  )
}

const timestampLimit = 64
const isoTime =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

export function timestamp(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const day = isoTime.exec(value)?.[1]
  if (!day || !Number.isFinite(Date.parse(value))) return false
  return new Date(day).toISOString().startsWith(day)
}
