import { randomUUID } from "node:crypto"
import fs, { constants } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"

import { generalDefaults } from "../general-preferences.mjs"
import { isProfileRecord, parseProfile } from "../local-profile.mjs"

const draftProfile = "composer-drafts"
const initialProfiles = new Map([
  [draftProfile, {}],
  ["plugin-consent", {}],
  ["feed-position", {}],
  ["machine-keys", {}],
  ["sidebar-selection", {}],
  ["sidebar-sync", {}],
  ["lan-preference", {}],
  ["project-defaults", {}],
  ["model-defaults", {}],
  ["general-preferences", generalDefaults],
  ["model-picker", {}],
  ["project-stars", {}],
  ["workspace-pins", {}],
  ["workspace-sections", {}]
])
const maxProfileBytes = 64 * 1024
const maxDraftProfileBytes = 4 * 1024 * 1024
const directoryMode = 0o700
const fileMode = 0o600
const modeMask = 0o7777n
const unsafeDirectoryBits = 0o7022n
const stat = { bigint: true }
const optional = { ...stat, throwIfNoEntry: false }
const darwinNoFollowAny = 0x20000000
const darwinExclusiveLock = 0x20
const noFollow = process.platform === "darwin" ? darwinNoFollowAny : constants.O_NOFOLLOW
const exclusiveLock = process.platform === "darwin" ? darwinExclusiveLock : 0
const readFlags = constants.O_RDONLY | constants.O_NONBLOCK | noFollow
const createFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow

export function localProfile(home, name) {
  const defaults = initialProfiles.get(name)
  if (!defaults) throw new Error("Invalid Blood profile name")
  const storage = profileStorage(home, name)

  return function readProfile() {
    const previous = storage.current()
    let profile = { ...defaults }
    if (previous) profile = readRecord(storage, previous)
    checkRecord(profile, defaults)
    const original = JSON.stringify(profile)

    function save() {
      const next = JSON.stringify(profile)
      if (next === original) return
      if (Buffer.byteLength(next) + 1 > storage.maxBytes) throw new Error("Blood profile too large")
      checkRecord(JSON.parse(next), defaults)
      publish(storage, previous, next + "\n")
    }

    if (name === "sidebar-sync" || name === "lan-preference")
      return { profile, save, acquire: () => acquire(storage) }
    return { profile, save }
  }
}

function checkRecord(profile, defaults) {
  if (!isProfileRecord(profile)) throw new Error("Invalid Blood profile")
  if (!Object.keys(defaults).every((key) => Object.hasOwn(profile, key)))
    throw new Error("Incomplete Blood general preferences")
}

function profileStorage(home, name) {
  const supported = process.geteuid && noFollow && constants.O_NONBLOCK
  if (!supported) throw new Error("Cannot verify Blood profile permissions")
  const absolute = typeof home === "string" && isAbsolute(home) && dirname(home) !== home
  if (!absolute || resolve(home) !== home) throw new Error("Expected an absolute user home")

  const library = join(home, "Library")
  const support = join(library, "Application Support")
  const folder = join(support, "Codevisor Blood")
  const path = join(folder, name + ".json")
  let maxBytes = maxProfileBytes
  if (name === draftProfile) maxBytes = maxDraftProfileBytes
  if (name === "machine-keys") maxBytes = 1024 * 1024
  const known = new Map([[home, fs.lstatSync(home, stat)]])

  function verify(create = false) {
    for (const dir of [home, library, support, folder]) {
      const previous = known.get(dir)
      let info = fs.lstatSync(dir, optional)
      if (previous && !sameEntry(previous, info)) throw new Error("Blood profile directory changed")
      if (!info) {
        if (!create) return false
        fs.mkdirSync(dir, { mode: directoryMode })
        info = fs.lstatSync(dir, stat)
      }
      checkDirectory(dir, info, dir === folder)
      known.set(dir, info)
    }
    return true
  }

  function current(create = false) {
    if (!verify(create)) return undefined
    const info = fs.lstatSync(path, optional)
    if (info) checkFile(info, maxBytes)
    return info
  }

  return { path, current, verify, maxBytes }
}

function checkDirectory(path, info, privateFolder) {
  const trusted =
    info.isDirectory() &&
    info.uid === BigInt(process.geteuid()) &&
    !(info.mode & unsafeDirectoryBits) &&
    fs.realpathSync.native(path) === path
  if (!trusted) throw new Error("Unsafe Blood profile directory")
  if (privateFolder && (info.mode & modeMask) !== BigInt(directoryMode))
    throw new Error("Blood profile directory is not private")
}

function checkFile(info, maxBytes) {
  const safe =
    info.isFile() &&
    info.nlink === 1n &&
    info.uid === BigInt(process.geteuid()) &&
    (info.mode & modeMask) === BigInt(fileMode)
  if (!safe) throw new Error("Unsafe Blood profile file")
  if (info.size > maxBytes) throw new Error("Blood profile too large")
}

function sameEntry(before, after) {
  return (
    after &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.birthtimeNs === after.birthtimeNs
  )
}

function checkVersion(before, after) {
  if (!before && !after) return
  const unchanged =
    before &&
    sameEntry(before, after) &&
    before.ctimeNs === after.ctimeNs &&
    before.size === after.size &&
    before.mode === after.mode &&
    before.uid === after.uid &&
    after.nlink === 1n
  if (!unchanged) throw new Error("Blood profile changed")
}

function readRecord(storage, previous) {
  const file = fs.openSync(storage.path, readFlags)
  try {
    checkVersion(previous, fs.fstatSync(file, stat))
    const bytes = Buffer.alloc(Number(previous.size) + 1)
    const count = fs.readSync(file, bytes)
    if (count !== bytes.length - 1) throw new Error("Incomplete Blood profile")
    checkVersion(previous, fs.fstatSync(file, stat))
    checkVersion(previous, storage.current())
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, count))
    return parseProfile(text, "Blood profile")
  } finally {
    fs.closeSync(file)
  }
}

function publish(storage, previous, text) {
  checkVersion(previous, storage.current(true))
  const temporary = storage.path + "." + randomUUID()
  const file = fs.openSync(temporary, createFlags, fileMode)
  let created
  try {
    let ready
    try {
      created = fs.fstatSync(file, stat)
      checkFile(created, storage.maxBytes)
      storage.verify()
      ready = writeTemporary(file, text, storage.maxBytes)
    } finally {
      fs.closeSync(file)
    }
    commit(storage, previous, temporary, ready)
  } finally {
    if (created) removeTemporary(storage, temporary, created)
  }
}

function writeTemporary(file, text, maxBytes) {
  fs.writeFileSync(file, text)
  fs.fsyncSync(file)
  const ready = fs.fstatSync(file, stat)
  if (ready.size !== BigInt(Buffer.byteLength(text))) throw new Error("Incomplete Blood profile")
  checkFile(ready, maxBytes)
  return ready
}

function removeTemporary(storage, temporary, created) {
  storage.verify()
  if (sameEntry(created, fs.lstatSync(temporary, optional))) fs.unlinkSync(temporary)
}

function commit(storage, previous, temporary, ready) {
  checkVersion(previous, storage.current())
  let lock
  try {
    if (previous) {
      lock = fs.openSync(storage.path, readFlags | exclusiveLock)
      checkVersion(previous, fs.fstatSync(lock, stat))
    }
    checkVersion(previous, storage.current())
    checkVersion(ready, fs.lstatSync(temporary, stat))
    if (previous) fs.renameSync(temporary, storage.path)
    else fs.linkSync(temporary, storage.path)
  } finally {
    if (lock !== undefined) fs.closeSync(lock)
  }
}

const inUse = new Set()

function acquire(storage) {
  storage.current(true)
  const path = storage.path + ".lock"
  if (inUse.has(path)) throw new Error("Blood preference is busy")
  const file = fs.openSync(path, readFlags | constants.O_CREAT | exclusiveLock, fileMode)
  try {
    const stamp = fs.fstatSync(file, stat)
    checkFile(stamp, 0)
    storage.verify()
    checkVersion(stamp, fs.lstatSync(path, stat))
  } catch (error) {
    fs.closeSync(file)
    throw error
  }
  inUse.add(path)
  return () => {
    inUse.delete(path)
    fs.closeSync(file)
  }
}
