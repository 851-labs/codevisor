import { randomUUID } from "node:crypto"
import { fstatSync, linkSync, lstatSync, realpathSync, unlinkSync } from "node:fs"
import { open } from "node:fs/promises"
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path"

const privateMode = 0o600
const modeMask = 0o7777n

export function copyRequest(line, route, fields, limit) {
  const prefix = route + ":"
  if (!validLine(line, prefix, limit)) return undefined

  const body = line.slice(prefix.length)
  const request = JSON.parse(body)
  if (!request) return undefined
  if (!fields.every((field) => Object.hasOwn(request, field))) return undefined
  if (typeof request.key !== "string") return undefined
  if (typeof request.path !== "string") return undefined

  const outsideStrings = body.replace(/"(?:[^"\\]|\\.)*"/gu, "")
  if (outsideStrings.match(/:/g)?.length !== fields.length) return undefined
  return request
}

export function prepareCopy(path, policy) {
  if (!localPath(path)) return undefined
  if (!basename(path, extname(path)).trim()) return undefined

  const folder = dirname(path)
  const identity = directory(folder, policy)
  if (lstatSync(path, { throwIfNoEntry: false })) return undefined

  function verifyDirectory() {
    if (!sameEntry(identity, directory(folder, policy))) throw new Error("Save directory changed")
  }

  return (bytes) => publish(path, folder, verifyDirectory, bytes)
}

function validLine(line, prefix, limit) {
  return (
    typeof line === "string" &&
    line.startsWith(prefix) &&
    line.length <= limit &&
    Buffer.byteLength(line) <= limit &&
    !/[\r\n]/u.test(line)
  )
}

function localPath(path) {
  if (!path.isWellFormed() || /[\p{Cc}\p{Bidi_Control}]/u.test(path)) return false
  if (!isAbsolute(path) || resolve(path) !== path) return false
  if (process.platform !== "win32") return !path.includes("\\")
  if (!/^[a-z]:\\/i.test(path) || /[<>:"|?*]/u.test(path.slice(2))) return false

  const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i
  const parts = path.slice(3).split("\\")
  return parts.every((part) => !device.test(part) && !/[. ]$/.test(part))
}

function directory(folder, policy) {
  policy?.verifyAncestors(folder)
  const info = lstatSync(folder, { bigint: true })
  if (!info.isDirectory() || realpathSync.native(folder) !== folder)
    throw new Error("Invalid save directory")
  policy?.verifyFolder(info)
  return info
}

function sameEntry(before, after) {
  return (
    before.dev === after.dev && before.ino === after.ino && before.birthtimeNs === after.birthtimeNs
  )
}

function verifyTemporary(path, created, length) {
  const ready = lstatSync(path, { bigint: true })
  if (!ready.isFile() || ready.nlink !== 1n || !sameEntry(created, ready))
    throw new Error("Temporary file changed")
  if (ready.size !== BigInt(length)) throw new Error("Incomplete copy")
  if (process.platform !== "win32" && (ready.mode & modeMask) !== BigInt(privateMode))
    throw new Error("Copy is not private")
}

async function publish(path, folder, verifyDirectory, bytes) {
  verifyDirectory()
  const temporary = join(folder, ".codevisor-blood-" + randomUUID() + ".partial")
  const file = await open(temporary, "wx", privateMode)
  let created
  try {
    try {
      created = fstatSync(file.fd, { bigint: true })
      verifyDirectory()
      await file.chmod(privateMode)
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }

    verifyDirectory()
    verifyTemporary(temporary, created, bytes.byteLength)
    linkSync(temporary, path)
  } finally {
    const entry = lstatSync(temporary, { bigint: true, throwIfNoEntry: false })
    if (entry && (!created || sameEntry(created, entry))) unlinkSync(temporary)
  }
}
