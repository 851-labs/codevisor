import { execFileSync, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

import { desktopResources } from "./packaging/resources.mjs"

function directory(parent, name = ".") {
  const target = join(parent, name)
  mkdirSync(target, { recursive: true })
  if (!lstatSync(target).isDirectory()) throw new Error("Expected a bundle directory: " + target)
  return target
}

export function stageResources(root, os, identity) {
  for (const [relative, contents] of desktopResources(os, identity)) {
    const parts = relative.split("/")
    const name = parts.pop()
    const parent = parts.reduce(directory, root)
    replaceMetadata(join(parent, name), contents, Boolean(identity?.launch))
  }
}

export function stageMacApp(artifacts, binary, identity, { sign = false } = {}) {
  const { name, identifier, launch } = identity
  if (sign && !launch) throw new Error("Local signing requires a worktree development app")
  const root = directory(directory(artifacts), name + ".app")
  const contents = directory(root, "Contents")
  const executable = join(directory(contents, "MacOS"), name)
  stageResources(root, "darwin", identity)
  const writeLaunch = () => {
    if (launch) replaceMetadata(join(artifacts, identifier + ".json"), JSON.stringify(launch), true)
  }
  if (sign) {
    signDevelopment({ artifacts, binary, identity, root, contents, executable, writeLaunch })
  } else if (launch && sameExecutable(binary, executable)) {
    writeLaunch()
  } else {
    replace(
      executable,
      (file) => {
        copyFileSync(binary, file, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
      },
      writeLaunch
    )
  }
  return executable
}

function hasBytes(path, bytes) {
  const matches = (file) => {
    const current = Buffer.allocUnsafe(bytes.length)
    return readSync(file, current) === current.length && current.equals(bytes)
  }
  return sameFile(path, bytes.length, matches)
}

function replaceMetadata(path, data, reuse) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
  if (reuse && hasBytes(path, bytes)) return
  replace(path, (file) => writeFileSync(file, bytes, { flag: "wx" }))
}

function replace(path, write, beforeCommit) {
  const staged = path + "." + randomUUID()
  write(staged)
  try {
    beforeCommit?.()
    renameSync(staged, path)
  } catch (error) {
    unlinkSync(staged)
    throw error
  }
}

function sameFile(path, size, matches) {
  const old = lstatSync(path, { throwIfNoEntry: false })
  if (!old?.isFile() || old.size !== size || old.nlink !== 1) return false
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(file)
    return stat.ino === old.ino && stat.dev === old.dev && stat.size === size && matches(file, stat)
  } finally {
    closeSync(file)
  }
}

export function sameExecutable(binary, executable) {
  const source = openSync(binary, "r")
  try {
    const { size, mode } = fstatSync(source)
    return sameFile(executable, size, (current, stat) => {
      if (stat.mode !== mode) return false
      const a = Buffer.allocUnsafe(Math.min(size, 1024 * 1024))
      const b = Buffer.allocUnsafe(a.length)
      for (let offset = 0; offset < size; offset += a.length) {
        const length = Math.min(size - offset, a.length)
        if (readSync(source, a, 0, length) !== length || readSync(current, b, 0, length) !== length)
          return false
        if (!a.subarray(0, length).equals(b.subarray(0, length))) return false
      }
      return true
    })
  } finally {
    closeSync(source)
  }
}

function buildRecord(binary) {
  const file = lstatSync(binary, { bigint: true })
  if (!file.isFile()) throw new Error("Expected a regular development executable")
  return Buffer.from(
    [file.dev, file.ino, file.mode, file.size, file.ctimeNs, file.mtimeNs].join(":")
  )
}

function signatureMatches(root, identifier) {
  const requirement = '=identifier "' + identifier + '"'
  const args = ["--verify", "--strict", "-R", requirement, root]
  return spawnSync("/usr/bin/codesign", args, { stdio: "ignore" }).status === 0
}

function regularOutput(path) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  return file?.isFile() && file.nlink === 1
}

function signDevelopment({ artifacts, binary, identity, root, contents, executable, writeLaunch }) {
  const seal = join(directory(contents, "_CodeSignature"), "CodeResources")
  const record = join(directory(contents, "Resources"), "DevelopmentBuild")
  const build = buildRecord(binary)
  if (
    regularOutput(executable) &&
    regularOutput(seal) &&
    hasBytes(record, build) &&
    lstatSync(executable).mode === lstatSync(binary).mode &&
    signatureMatches(root, identity.identifier)
  ) {
    writeLaunch()
    return
  }

  const scratch = mkdtempSync(join(artifacts, ".sign-"))
  try {
    const staged = stageMacApp(scratch, binary, { ...identity, launch: undefined })
    if (!build.equals(buildRecord(binary)))
      throw new Error("Development executable changed during staging")
    const app = join(scratch, identity.name + ".app")
    writeFileSync(join(app, "Contents", "Resources", "DevelopmentBuild"), build, { flag: "wx" })
    const args = ["--force", "--sign", "-", "--identifier", identity.identifier, app]
    execFileSync("/usr/bin/codesign", args, { stdio: "pipe" })
    const resources = readFileSync(join(app, "Contents", "_CodeSignature", "CodeResources"))
    writeLaunch()
    replaceMetadata(record, build, true)
    replaceMetadata(seal, resources, true)
    renameSync(staged, executable)
    if (!signatureMatches(root, identity.identifier))
      throw new Error("Invalid development app signature")
  } finally {
    rmSync(scratch, { recursive: true })
  }
}
