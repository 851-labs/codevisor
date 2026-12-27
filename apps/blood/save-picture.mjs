import { randomUUID } from "node:crypto"
import { fstatSync, linkSync, lstatSync, realpathSync, unlinkSync } from "node:fs"
import { open } from "node:fs/promises"
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path"

import { checkedRaster } from "./staging.mjs"
import { fileType } from "./upload-rules.mjs"

const route = "@save-picture"
const prefix = route + ":"
const requestLimit = 64 * 1024
const privateMode = 0o600
const fields = ["key", "delivered", "path"]
const pictureKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const supported = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export async function savePicture(line, files, readChat) {
  const failure = { route, ok: false, key: "" }
  try {
    const request = parseRequest(line)
    if (!request) return failure
    failure.key = request.key

    const output = destination(request.path)
    if (!output) return failure

    const bytes = await readOriginal(request, files, readChat)
    const { original, mimeType } = checkedRaster(bytes)
    if (mimeType !== output.mimeType) return failure

    await publish(output, original)
    return { route, ok: true, key: request.key }
  } catch {
    return failure
  }
}

function parseRequest(line) {
  if (typeof line !== "string" || !line.startsWith(prefix) || line.length > requestLimit)
    return undefined
  if (Buffer.byteLength(line) > requestLimit || /[\r\n]/u.test(line)) return undefined

  const body = line.slice(prefix.length)
  const request = JSON.parse(body)
  if (!request || !fields.every((field) => Object.hasOwn(request, field))) return undefined
  if (typeof request.key !== "string" || !pictureKey.test(request.key)) return undefined
  if (typeof request.delivered !== "boolean" || typeof request.path !== "string") return undefined

  const outsideStrings = body.replace(/"(?:[^"\\]|\\.)*"/gu, "")
  if (outsideStrings.match(/:/g)?.length !== fields.length) return undefined
  return request
}

function readOriginal({ delivered, key }, files, readChat) {
  if (delivered) return readChat(key)
  return files.original(key)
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

function destination(path) {
  if (!localPath(path)) return undefined
  const mimeType = fileType(path)
  if (!supported.has(mimeType) || !basename(path, extname(path)).trim()) return undefined

  const folder = dirname(path)
  const identity = directory(folder)
  if (lstatSync(path, { throwIfNoEntry: false })) return undefined
  return { path, folder, identity, mimeType }
}

function directory(folder) {
  const info = lstatSync(folder, { bigint: true })
  if (!info.isDirectory() || realpathSync.native(folder) !== folder)
    throw new Error("Invalid save directory")
  return info
}

function sameEntry(before, after) {
  return (
    before.dev === after.dev && before.ino === after.ino && before.birthtimeNs === after.birthtimeNs
  )
}

function verifyDirectory({ folder, identity }) {
  if (!sameEntry(identity, directory(folder))) throw new Error("Save directory changed")
}

function verifyTemporary(path, created, length) {
  const ready = lstatSync(path, { bigint: true })
  if (!ready.isFile() || ready.nlink !== 1n || !sameEntry(created, ready))
    throw new Error("Temporary file changed")
  if (ready.size !== BigInt(length)) throw new Error("Incomplete picture")
  if (process.platform !== "win32" && (ready.mode & 0o7777n) !== BigInt(privateMode))
    throw new Error("Picture is not private")
}

async function publish(output, bytes) {
  verifyDirectory(output)
  const temporary = join(output.folder, ".codevisor-blood-" + randomUUID() + ".partial")
  const file = await open(temporary, "wx", privateMode)
  let created
  try {
    try {
      created = fstatSync(file.fd, { bigint: true })
      verifyDirectory(output)
      await file.chmod(privateMode)
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }

    verifyDirectory(output)
    verifyTemporary(temporary, created, bytes.byteLength)
    linkSync(temporary, output.path)
  } finally {
    const entry = lstatSync(temporary, { bigint: true, throwIfNoEntry: false })
    if (entry && (!created || sameEntry(created, entry))) unlinkSync(temporary)
  }
}
