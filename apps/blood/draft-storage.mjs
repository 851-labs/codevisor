import { createHash } from "node:crypto"
import fs, { constants } from "node:fs"
import { open } from "node:fs/promises"
import { dirname, isAbsolute, join, resolve } from "node:path"

import { fileChunks } from "./staging.mjs"

const stat = { bigint: true }
const optional = { ...stat, throwIfNoEntry: false }
const modeMask = 0o7777n
const directoryMode = 0o700
const fileMode = 0o600
const darwinNoFollowAny = 0x20000000
const darwinExclusiveLock = 0x20
const noFollow = process.platform === "darwin" ? darwinNoFollowAny : constants.O_NOFOLLOW
const exclusiveLock = process.platform === "darwin" ? darwinExclusiveLock : 0
const baseFlags = noFollow | constants.O_NONBLOCK
const createFlags = baseFlags | constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL

export function draftStorage(home) {
  const folder = privateFolder(home)

  function location(ref, initialize = false) {
    const directory = folder(initialize)
    const token = digest([ref.key, ref.name, ref.bytes, ref.sha256])
    const path = join(directory.path, token + ".blob")

    function current() {
      folder()
      return privateFile(fs.lstatSync(path, stat))
    }

    function version(info) {
      return digest([
        directory.identity,
        token,
        identity(info),
        String(info.ctimeNs),
        String(info.mtimeNs)
      ])
    }

    function verify(file, expected) {
      const opened = privateFile(fs.fstatSync(file.fd, stat))
      const entry = current()
      const matches = version(opened) === expected && version(entry) === expected
      if (!matches || opened.size !== BigInt(ref.bytes) || entry.size !== opened.size)
        throw new Error("Draft attachment changed")
    }

    return { path, current, version, verify }
  }

  async function create(ref, writeTo) {
    const blob = location(ref, true)
    const file = await open(blob.path, createFlags, fileMode)
    let created
    try {
      try {
        created = privateFile(fs.fstatSync(file.fd, stat))
        if (identity(created) !== identity(blob.current())) throw new Error("Draft file replaced")
        await writeTo(file)
        await file.sync()
        const version = blob.version(fs.fstatSync(file.fd, stat))
        blob.verify(file, version)
        return version
      } finally {
        await file.close()
      }
    } catch (error) {
      if (created && identity(created) === identity(blob.current())) fs.unlinkSync(blob.path)
      throw error
    }
  }

  function existing(ref) {
    const blob = location(ref)
    const before = blob.current()
    if (before.size !== BigInt(ref.bytes) || blob.version(before) !== ref.version)
      throw new Error("Draft attachment changed")

    return blob
  }

  async function access(ref, consume, deleting) {
    const blob = existing(ref)
    const lock = deleting ? exclusiveLock : 0
    const file = await open(blob.path, baseFlags | constants.O_RDONLY | lock)
    try {
      blob.verify(file, ref.version)
      await consume(file)
      blob.verify(file, ref.version)
      if (deleting) fs.unlinkSync(blob.path)
    } finally {
      await file.close()
    }
  }

  return {
    create,
    read: (ref, consume) => access(ref, consume, false),
    verify(ref) {
      existing(ref)
    },
    remove: (ref) => access(ref, (file) => checkContents(file, ref), true)
  }
}

function privateFolder(home) {
  const supported = process.geteuid && noFollow && constants.O_NONBLOCK
  if (!supported) throw new Error("Cannot verify draft permissions")
  const absolute = typeof home === "string" && isAbsolute(home) && dirname(home) !== home
  if (!absolute || resolve(home) !== home) throw new Error("Expected an absolute user home")

  const library = join(home, "Library")
  const support = join(library, "Application Support")
  const app = join(support, "Codevisor Blood")
  const path = join(app, "Draft Attachments")
  const directories = [home, library, support, app, path]
  const known = new Map()

  function verify(create = false) {
    checkAncestors(home)
    for (const dir of directories) {
      const previous = known.get(dir)
      let info = fs.lstatSync(dir, optional)
      if (previous && (!info || identity(info) !== previous))
        throw new Error("Draft directory changed")
      if (!info && create && dir !== home) {
        fs.mkdirSync(dir, { mode: directoryMode })
        info = fs.lstatSync(dir, stat)
      }
      if (!info) throw new Error("Missing draft directory")
      checkDirectory(dir, info, dir === app || dir === path)
      known.set(dir, identity(info))
    }
    return { path, identity: [...known.values()] }
  }

  const root = fs.lstatSync(home, stat)
  checkDirectory(home, root, false)
  known.set(home, identity(root))
  return verify
}

function checkAncestors(home) {
  for (let dir = dirname(home); dir !== dirname(dir); dir = dirname(dir)) {
    const info = fs.lstatSync(dir, stat)
    if (info.uid !== BigInt(process.geteuid())) return
    if (fs.lstatSync(join(dir, ".git"), optional)) throw new Error("Unsafe draft directory")
  }
}

function checkDirectory(path, info, privateMode) {
  const trusted =
    info.isDirectory() &&
    info.uid === BigInt(process.geteuid()) &&
    !(info.mode & 0o7022n) &&
    fs.realpathSync.native(path) === path
  if (!trusted || fs.lstatSync(join(path, ".git"), optional))
    throw new Error("Unsafe draft directory")
  if (privateMode && (info.mode & modeMask) !== BigInt(directoryMode))
    throw new Error("Draft directory is not private")
}

function privateFile(info) {
  const safe =
    info.isFile() &&
    info.uid === BigInt(process.geteuid()) &&
    info.nlink === 1n &&
    (info.mode & modeMask) === BigInt(fileMode)
  if (!safe) throw new Error("Unsafe draft file")
  return info
}

function identity(info) {
  return [info.dev, info.ino, info.birthtimeNs].join(":")
}

function digest(fields) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex")
}

async function checkContents(file, ref) {
  const hash = createHash("sha256")
  for await (const chunk of fileChunks(file, Number(ref.bytes))) hash.update(chunk)
  if (hash.digest("hex") !== ref.sha256) throw new Error("Draft attachment changed")
}
