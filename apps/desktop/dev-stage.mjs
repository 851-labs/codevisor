import { randomUUID } from "node:crypto"
import {
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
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

export function stageMacApp(artifacts, binary, identity) {
  const { name, identifier, launch } = identity
  const root = directory(directory(artifacts), name + ".app")
  const contents = directory(root, "Contents")
  const executable = join(directory(contents, "MacOS"), name)
  stageResources(root, "darwin", identity)
  const writeLaunch = () => {
    if (launch) replaceMetadata(join(artifacts, identifier + ".json"), JSON.stringify(launch), true)
  }
  if (launch && sameExecutable(binary, executable)) {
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

function replaceMetadata(path, data, reuse) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data)
  const matches = (file) => {
    const current = Buffer.allocUnsafe(bytes.length)
    return readSync(file, current) === current.length && current.equals(bytes)
  }
  if (reuse && sameFile(path, bytes.length, matches)) return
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

function sameExecutable(binary, executable) {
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
