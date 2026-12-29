import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync
} from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"

import { failedContender, matchesReadyBoot, sameBoot, validAddress } from "./records.mjs"

const maxRecordBytes = 16n * 1024n
const privateMode = 0o600n
const leaseMode = 0o644n
const othersMayWrite = 0o022n
const statOptions = { bigint: true }

export function managedRecord(home) {
  const { data, directories } = managedDirectories(home)
  const address = readRecord(join(data, "server-port.json"), privateMode)
  const record = address.value
  if (!validAddress(record) || record.pid === 1) throw new Error("Invalid managed server address")

  const startup = readRecord(join(data, "server-startup.json"), privateMode)
  if (!readyStartup(record, startup.value)) throw new Error("Managed server startup is not ready")

  const database = join(data, "codevisor-server.sqlite")
  const owner = readRecord(database + ".server-owner.json", leaseMode)
  if (!ownsDatabase(record, owner.value, database)) throw new Error("Managed server owner changed")

  const { pid, port, bootId } = record
  process.kill(pid, 0)
  verifySnapshot(directories, [address, startup, owner])
  return { pid, port, bootId }
}

export function acceptsManagedBoot(record, health, info) {
  if (!record || info?.platform !== "darwin" || !validVersion(info.version)) return false
  const managed = health?.serviceManaged === true && health.appOwned === true
  return managed && matchesReadyBoot(record, health, info)
}

function validVersion(version) {
  return typeof version === "string" && version.length > 0 && version.trim() === version
}

function readyStartup(record, startup) {
  if (startup?.version !== 1) return false
  if (sameBoot(record, startup)) return startup.stage === "ready" && startup.state === "ready"
  return (
    startup.pid > 1 &&
    startup.pid !== record.pid &&
    startup.bootId !== record.bootId &&
    failedContender(startup)
  )
}

function ownsDatabase(record, owner, database) {
  return sameBoot(record, owner) && owner.databasePath === database && owner.appOwned === true
}

function managedDirectories(home) {
  const supported = process.geteuid && constants.O_NOFOLLOW && constants.O_NONBLOCK
  if (!supported) throw new Error("Cannot verify managed server file ownership on this platform")

  const absolute = typeof home === "string" && isAbsolute(home) && dirname(home) !== home
  if (!absolute || resolve(home) !== home) throw new Error("Expected an absolute user home")

  const root = join(home, ".codevisor")
  const data = join(root, "data")
  const directories = [home, root, data].map((path) => ({ path, meta: directoryMetadata(path) }))
  return { data, directories }
}

function directoryMetadata(path) {
  const meta = lstatSync(path, statOptions)
  const trusted = meta.isDirectory() && owned(meta) && realpathSync.native(path) === path
  if (!trusted) throw new Error("Untrusted managed server directory")
  return meta
}

function owned(meta) {
  return meta.uid === BigInt(process.geteuid()) && (meta.mode & othersMayWrite) === 0n
}

function trustedFile(meta, allowedMode) {
  return (
    meta.isFile() &&
    meta.nlink === 1n &&
    owned(meta) &&
    (meta.mode & 0o7777n & ~allowedMode) === 0n &&
    meta.size > 0n &&
    meta.size <= maxRecordBytes
  )
}

function readRecord(path, allowedMode) {
  const meta = lstatSync(path, statOptions)
  if (!trustedFile(meta, allowedMode)) throw new Error("Untrusted managed server record")

  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    verifyFile(meta, fstatSync(file, statOptions))
    const bytes = Buffer.alloc(Number(meta.size) + 1)
    const count = readSync(file, bytes)
    if (count !== bytes.length - 1) throw new Error("Incomplete managed server record")
    verifyFile(meta, fstatSync(file, statOptions))
    return { path, meta, value: parseRecord(bytes.subarray(0, count)) }
  } finally {
    closeSync(file)
  }
}

function verifySnapshot(directories, records) {
  for (const { path, meta } of directories) {
    if (!sameIdentity(meta, directoryMetadata(path)))
      throw new Error("Managed server directory changed")
  }
  for (const { path, meta } of records) verifyFile(meta, lstatSync(path, statOptions))
}

function sameIdentity(expected, actual) {
  return (
    actual.dev === expected.dev &&
    actual.ino === expected.ino &&
    actual.uid === expected.uid &&
    actual.mode === expected.mode
  )
}

function verifyFile(expected, actual) {
  const unchanged =
    sameIdentity(expected, actual) &&
    actual.ctimeNs === expected.ctimeNs &&
    actual.size === expected.size &&
    actual.nlink === 1n
  if (!unchanged) throw new Error("Managed server record changed")
}

function parseRecord(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  const value = JSON.parse(text)
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid managed server record")
  return value
}
