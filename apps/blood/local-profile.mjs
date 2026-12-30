import { hash, randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { dirname, join } from "node:path"

import { validId } from "./records.mjs"

export function localMachineKey(info) {
  if (
    info?.kind !== "local" ||
    !validId(info.id) ||
    !validId(info.machineId) ||
    (info.cloudDeviceId != null && !validId(info.cloudDeviceId))
  )
    throw new Error("Invalid local machine")
  return hash("sha256", JSON.stringify([info.id, info.machineId, info.cloudDeviceId]))
}

const maxProfileBytes = 64 * 1024

export function localProfile(repo, name) {
  const validName = typeof name === "string" && /^[a-z]+(?:-[a-z]+)*$/.test(name)
  if (!validName) throw new Error("Invalid Blood profile name")

  if (typeof repo === "function") return repo(name)

  const label = "Blood " + name.replaceAll("-", " ")
  const root = lstatSync(repo, { bigint: true })

  function storagePath(create = false) {
    const validRoot =
      root.isDirectory() && dirname(repo) !== repo && realpathSync.native(repo) === repo
    if (!validRoot) throw new Error("Invalid Blood worktree root")
    if (!sameFile(root, lstatSync(repo, { bigint: true })))
      throw new Error("Blood worktree changed")
    return profilePath(repo, name, create)
  }

  return function readProfile() {
    const path = storagePath()
    const previous = path && profileStat(path, label)
    const profile = readFile(path, previous, label)
    if (!isProfileRecord(profile)) throw new Error(`Invalid ${label} profile`)

    const save = () => writeProfile(storagePath(true), profile, previous, label)
    return { profile, save }
  }
}

export function isProfileRecord(value) {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && !JSON.isRawJSON(value)
  )
}

function profilePath(repo, name, create) {
  let folder = repo
  for (const part of ["tmp", "blood", "profile"]) {
    folder = join(folder, part)
    let info = lstatSync(folder, { throwIfNoEntry: false })
    if (!info) {
      if (!create) return undefined
      mkdirSync(folder, { mode: 0o700 })
      info = lstatSync(folder)
    }
    const validDirectory = info.isDirectory() && realpathSync.native(folder) === folder
    if (!validDirectory) throw new Error("Invalid Blood profile directory")
  }
  return join(folder, name + ".json")
}

function profileStat(path, label) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!info) return undefined
  const safeFile = info.isFile() && info.nlink === 1n
  if (!safeFile) throw new Error(`Unsafe ${label} file`)
  if (info.size > maxProfileBytes) throw new Error(`${label} profile too large`)
  return info
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
}

function checkVersion(previous, current, label) {
  if (!previous && !current) return
  const unchanged =
    previous &&
    current &&
    sameFile(previous, current) &&
    previous.ctimeNs === current.ctimeNs &&
    previous.size === current.size &&
    current.nlink === 1n
  if (!unchanged) throw new Error(`${label} profile changed`)
}

function readFile(path, previous, label) {
  if (!previous) return {}
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    checkVersion(previous, fstatSync(file, { bigint: true }), label)
    const bytes = Buffer.alloc(Number(previous.size) + 1)
    const count = readSync(file, bytes)
    if (count !== bytes.length - 1) throw new Error(`Incomplete ${label} profile`)
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count))
    return parseProfile(text, label)
  } finally {
    closeSync(file)
  }
}

export function parseProfile(text, label) {
  let savedFields = 0
  const profile = JSON.parse(text, (key, value, context) => {
    if (typeof value === "number") return JSON.rawJSON(context.source)
    if (isProfileRecord(value)) savedFields += Object.keys(value).length
    return value
  })

  const outsideStrings = text.replace(/"(?:[^"\\]|\\.)*"/gu, "")
  const fieldCount = outsideStrings.match(/:/g)?.length ?? 0
  if (savedFields !== fieldCount) throw new Error(`Duplicate ${label} field`)
  return profile
}

function writeProfile(path, profile, previous, label) {
  const text = JSON.stringify(profile) + "\n"
  if (Buffer.byteLength(text) > maxProfileBytes) throw new Error(`${label} profile too large`)

  const temporary = path + "." + randomUUID()
  const file = openSync(temporary, "wx", 0o600)
  try {
    try {
      writeFileSync(file, text, { flush: true })
    } finally {
      closeSync(file)
    }
    checkVersion(previous, profileStat(path, label), label)
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
}
