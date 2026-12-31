import { hash } from "node:crypto"
import { lstatSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { checkedRaster, decodePicture } from "./staging.mjs"
import { fileType } from "./upload-rules.mjs"

const maxBytes = 32n * 1024n * 1024n
const maxNameBytes = 255
const maxPathLength = 32768

export function imageFile(title) {
  return visibleName(title) && title === title.trim() && /\.(png|jpe?g|webp)$/i.test(title)
}

export async function readWorkspaceImage(request) {
  try {
    const { root, path, verify, download, retain } = request
    const source = workspaceFile(root, path)
    const reader = { source, verify, download }
    const original = await rasterBytes(reader)
    const picture = await decodePicture(original)
    source.recheck(await verify())
    if (!retain) return picture

    const digest = hash("sha256", original)
    const exportKey = retain(readOriginal.bind(null, reader, digest))
    return { ...picture, exportKey }
  } catch {
    throw unavailable()
  }
}

async function readOriginal(reader, digest) {
  const original = await rasterBytes(reader)
  if (hash("sha256", original) !== digest) throw unavailable()
  reader.source.recheck(await reader.verify())
  return original
}

async function rasterBytes({ source, verify, download }) {
  source.recheck(await verify())
  const response = await download(source.path)
  const bytes = await imageBytes(response, source)
  source.recheck()

  const { original, mimeType } = checkedRaster(bytes)
  if (mimeType !== source.mimeType) throw unavailable()
  return original
}

function unavailable() {
  return new Error("Image unavailable")
}

function visibleName(name) {
  return (
    typeof name === "string" &&
    Buffer.byteLength(name) <= maxNameBytes &&
    !/^[\p{White_Space}\p{Default_Ignorable_Code_Point}]*(?:\.|$)/u.test(name) &&
    !/[\\/:\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name)
  )
}

function localPath(path) {
  if (typeof path !== "string" || path.length > maxPathLength) return false
  if (!path.isWellFormed() || /\p{Cc}/u.test(path)) return false
  if (!isAbsolute(path) || resolve(path) !== path || dirname(path) === path) return false
  return process.platform !== "win32" || /^[a-z]:\\/i.test(path)
}

function workspaceFile(root, path) {
  if (!localPath(root) || !localPath(path) || !path.startsWith(root + sep)) throw unavailable()
  const parts = path.slice(root.length + 1).split(sep)
  const name = parts.pop()
  if (!imageFile(name) || !parts.every(visibleName)) throw unavailable()

  const before = snapshot(root, parts, path)
  return {
    path,
    name,
    mimeType: fileType(name),
    size: Number(before.file.size),
    mtimeNs: before.file.mtimeNs,
    recheck(verified) {
      if (verified === false) throw unavailable()
      if (!isDeepStrictEqual(before, snapshot(root, parts, path))) throw unavailable()
    }
  }
}

function snapshot(root, parts, path) {
  if (realpathSync.native(root) !== root) throw unavailable()
  const parents = [directory(root)]
  let folder = root
  for (const part of parts) {
    folder = join(folder, part)
    parents.push(directory(folder))
  }

  const file = lstatSync(path, { bigint: true })
  if (!file.isFile() || file.nlink !== 1n) throw unavailable()
  if (file.size <= 0n || file.size > maxBytes) throw unavailable()
  if (realpathSync.native(path) !== path) throw unavailable()
  return { parents, file: identity(file) }
}

function directory(path) {
  const info = lstatSync(path, { bigint: true })
  if (!info.isDirectory()) throw unavailable()
  const { dev, ino, birthtimeNs } = info
  return { dev, ino, birthtimeNs }
}

function identity({ dev, ino, size, birthtimeNs, mtimeNs, ctimeNs }) {
  return { dev, ino, size, birthtimeNs, mtimeNs, ctimeNs }
}

function matchesResponse({ status, redirected, headers }, source) {
  return (
    status === 200 &&
    redirected === false &&
    !headers.has("content-range") &&
    !headers.has("content-encoding") &&
    !headers.has("transfer-encoding") &&
    headers.get("content-length") === String(source.size) &&
    headers.get("content-type") === source.mimeType &&
    matchesFileHeaders(headers, source)
  )
}

function matchesFileHeaders(headers, { name, size, mtimeNs }) {
  const second = 1_000_000_000n
  const mtimeMs = Number(mtimeNs / second) * 1000 + Number(mtimeNs % second) / 1_000_000
  const tag = '"' + size.toString(16) + "-" + Math.round(mtimeMs * 1000).toString(16) + '"'
  const disposition = "inline; filename*=UTF-8''" + encodeURIComponent(name)
  const matchesIfPresent = (key, value) => !headers.has(key) || headers.get(key) === value
  return (
    matchesIfPresent("content-disposition", disposition) &&
    matchesIfPresent("etag", tag) &&
    matchesIfPresent("last-modified", new Date(mtimeMs).toUTCString())
  )
}

async function imageBytes(response, source) {
  if (!response?.body || response.bodyUsed) throw unavailable()
  const reader = response.body.getReader()
  try {
    if (!matchesResponse(response, source)) throw unavailable()
    source.recheck()
    return await readExactly(reader, source.size)
  } catch {
    await reader.cancel()
    throw unavailable()
  } finally {
    reader.releaseLock()
  }
}

export async function readExactly(reader, size) {
  const bytes = Buffer.alloc(size)
  let offset = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!(value instanceof Uint8Array) || value.byteLength > size - offset) throw unavailable()
    bytes.set(value, offset)
    offset += value.byteLength
  }
  if (offset !== size) throw unavailable()
  return bytes
}
