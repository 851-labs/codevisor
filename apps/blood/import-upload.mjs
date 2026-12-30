import { createHash } from "node:crypto"
import { lstat, readdir } from "node:fs/promises"
import { basename, dirname, extname, resolve } from "node:path/posix"

import { readJson } from "./worktree-http.mjs"

const maxFileBytes = 500 * 1024 * 1024
const blockSize = 64 * 1024
const maxReceiptBytes = 64 * 1024
const maxCopy = 10000
const timeout = 120000
const big = { bigint: true }

export function importUpload(record, stop, checkMachine) {
  return async function upload(entry) {
    const transfer = new AbortController()
    try {
      const { port } = record
      requireValid(Number.isInteger(port) && port > 0 && port <= 65535)
      const base = "http://127.0.0.1:" + port + "/v1/fs/"
      const signal = AbortSignal.any([stop.signal, transfer.signal])
      return await send(entry, base, signal, checkMachine)
    } catch {
      transfer.abort()
      throw new Error("Import failed")
    }
  }
}

async function send({ path, handle, size, verify }, base, signal, checkMachine) {
  signal.throwIfAborted()
  checkPath(path)
  requireValid((await checkMachine()) !== false)
  signal.throwIfAborted()

  const parents = await inspectParents(dirname(path))
  const item = await prepare(path, handle, size)
  requireValid((await verify()) === true)
  signal.throwIfAborted()
  await checkParents(parents)
  const existing = await existingNames(path, item.extension)
  await item.checkSource()
  signal.throwIfAborted()

  const sending = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  const response = await fetch(base + item.route, {
    ...item.request(sending),
    signal: sending,
    redirect: "error"
  })
  const result = await receipt(response, path, item.extension, existing)
  sending.throwIfAborted()
  await checkParents(parents)
  const written = await lstat(result, big)
  await item.confirm(written, base, result, AbortSignal.any([signal, AbortSignal.timeout(timeout)]))

  signal.throwIfAborted()
  requireValid((await checkMachine()) !== false)
  signal.throwIfAborted()
  requireValid((await verify()) === true)
  await item.checkSource()
  await checkParents(parents)
  checkRevision(written, await lstat(result, big))
  signal.throwIfAborted()
  return result
}

function requireValid(valid) {
  if (!valid) throw new Error("Import failed")
}

function checkPath(path) {
  requireValid(
    typeof path === "string" &&
      path.isWellFormed() &&
      path.startsWith("/") &&
      path !== "/" &&
      resolve(path) === path &&
      !/[\\\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(path) &&
      !path.split("/").some((part) => part.toLowerCase() === ".git")
  )
}

async function inspectParents(directory) {
  const parents = []
  let path = "/"
  for (const name of directory.split("/").filter(Boolean)) {
    path = resolve(path, name)
    const stat = await lstat(path, big)
    requireValid(stat.isDirectory())
    parents.push({ path, stat })
  }
  return parents
}

async function checkParents(parents) {
  for (const { path, stat } of parents) {
    const current = await lstat(path, big)
    requireValid(current.isDirectory() && sameIdentity(stat, current))
  }
}

function sameIdentity(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
}

function checkRevision(a, b) {
  requireValid(
    sameIdentity(a, b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs
  )
}

async function existingEntry(path) {
  try {
    return await lstat(path, big)
  } catch (error) {
    if (error.code !== "ENOENT") throw error
    return undefined
  }
}

async function existingNames(path, extension) {
  const target = await existingEntry(path)
  const names = new Set(await readdir(dirname(path)))
  if (target) {
    requireValid(target.isFile() || target.isDirectory())
    names.add(basename(path))
  }
  if (process.platform === "darwin") {
    const stem = basename(path, extension)
    const prefix = stem.normalize().toLowerCase() + " "
    const suffix = extension.normalize().toLowerCase()
    for (const name of names) {
      const folded = name.normalize().toLowerCase()
      if (!folded.startsWith(prefix) || !folded.endsWith(suffix)) continue
      const number = Number(folded.slice(prefix.length, folded.length - suffix.length))
      if (!Number.isInteger(number) || number < 2 || number > maxCopy) continue
      const candidate = stem + " " + number + extension
      if (!names.has(candidate) && (await existingEntry(resolve(dirname(path), candidate))))
        names.add(candidate)
    }
  }
  return names
}

async function prepare(path, handle, size) {
  if (handle === undefined) {
    requireValid(size === undefined || size === 0)
    return {
      route: "mkdir",
      extension: "",
      request: () => ({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, conflict: "keepBoth" })
      }),
      checkSource() {},
      confirm(stat) {
        requireValid(stat.isDirectory())
      }
    }
  }

  requireValid(Number.isSafeInteger(size) && size >= 0 && size <= maxFileBytes)
  const before = await handle.stat(big)
  requireValid(before.isFile() && before.size === BigInt(size))
  async function checkSource() {
    checkRevision(before, await handle.stat(big))
  }

  let digest
  async function* bytes(signal) {
    const hash = createHash("sha256")
    let offset = 0
    while (offset < size) {
      signal.throwIfAborted()
      const chunk = Buffer.allocUnsafe(Math.min(blockSize, size - offset))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset)
      requireValid(bytesRead > 0)
      signal.throwIfAborted()
      const data = chunk.subarray(0, bytesRead)
      hash.update(data)
      offset += bytesRead
      yield data
    }
    await checkSource()
    digest = hash.digest("hex")
  }

  return {
    route: "file?" + new URLSearchParams({ path, conflict: "keepBoth" }),
    extension: extname(path),
    request: (signal) => ({
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(size) },
      body: bytes(signal),
      duplex: "half"
    }),
    checkSource,
    async confirm(stat, base, result, signal) {
      requireValid(digest && stat.isFile() && stat.nlink === 1n && stat.size === before.size)
      requireValid(!sameIdentity(before, stat))
      requireValid(digest === (await writtenHash(base, result, size, signal)))
    }
  }
}

async function receipt(response, path, extension, existing) {
  if (response.status !== 201 || response.redirected) {
    await response.body?.cancel()
    throw new Error("Import failed")
  }
  const data = await readJson(response, maxReceiptBytes, true)
  const result = data.path
  checkPath(result)
  requireValid(Object.keys(data).length === 1 && !existing.has(basename(result)))
  if (result === path) return result

  const stem = path.slice(0, path.length - extension.length)
  const copy = Number(result.slice(stem.length + 1, result.length - extension.length))
  requireValid(Number.isInteger(copy) && copy >= 2 && copy <= maxCopy)
  requireValid(result === stem + " " + copy + extension)
  return result
}

async function writtenHash(base, path, size, signal) {
  signal.throwIfAborted()
  const url = base + "file?" + new URLSearchParams({ path })
  const response = await fetch(url, { method: "GET", signal, redirect: "error" })
  const declared = response.headers.get("content-length")
  const partial =
    response.headers.has("content-range") || (declared !== null && declared !== String(size))
  if (response.status !== 200 || response.redirected || partial) {
    await response.body?.cancel()
    throw new Error("Import failed")
  }
  const hash = createHash("sha256")
  let length = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    length += chunk.byteLength
    requireValid(length <= size)
    hash.update(chunk)
  }
  requireValid(length === size)
  return hash.digest("hex")
}
