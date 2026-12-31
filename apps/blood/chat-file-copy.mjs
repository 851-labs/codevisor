import { lstatSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, extname, join, sep } from "node:path"

import { safeName } from "./media-tool-parts.mjs"
import { validId } from "./records.mjs"
import { prepareStreamCopy } from "./save-copy.mjs"
import { directoryPolicy } from "./save-directory.mjs"

const fileLimit = 500 * 1024 * 1024
const readSize = 512 * 1024
const chunkLimit = 4 * 1024 * 1024
const inactivity = 30_000
const mediaType = /^[a-z\d][a-z\d!#$&^_-]{0,126}\/[a-z\d][a-z\d!#$&^_.+-]{0,126}$/i
const pdfHeader = Buffer.from("%PDF-")
const stat = { bigint: true, throwIfNoEntry: false }

export async function copyChatFile({ file, path, download, verify, signal, beforePublish }) {
  const controller = new AbortController()
  let target
  try {
    const source = { ...file }
    if (!validSource(source)) throw unavailable()
    const active = AbortSignal.any([controller.signal, signal].filter(Boolean))
    active.throwIfAborted()
    target = destination(path, source.name)

    const publish = prepareStreamCopy(target.path, target.policy)
    if (!publish) throw unavailable()
    const transfer = copyTransfer(source, download, verify, active, controller, beforePublish)
    const created = await publish(transfer)
    return { path: target.path, dispose: async () => target.remove(created) }
  } catch {
    controller.abort()
    target?.remove()
    throw unavailable()
  }
}

function unavailable() {
  return new Error("Chat file unavailable")
}

function validSource({ kind, fileId, name, mimeType, sizeBytes }) {
  return (
    kind === "file" &&
    validId(fileId) &&
    visibleName(name) &&
    typeof mimeType === "string" &&
    mediaType.test(mimeType) &&
    Number.isSafeInteger(sizeBytes) &&
    sizeBytes >= 0 &&
    sizeBytes <= fileLimit
  )
}

function visibleName(name) {
  return safeName(name) && !/\p{Cf}/u.test(name) && !name.endsWith(".")
}

function destination(path, name) {
  if (path === undefined) return preview(name)
  if (typeof path !== "string" || !visibleName(basename(path))) throw unavailable()
  if (path.split(sep).some((part) => part.startsWith("."))) throw unavailable()
  if (extname(path) !== extname(name)) throw unavailable()
  return { path, policy: directoryPolicy, remove() {} }
}

function preview(name) {
  const root = realpathSync.native(tmpdir())
  const folder = mkdtempSync(join(root, "codevisor-chat-"))
  const directory = lstatSync(folder, stat)
  const path = join(folder, name)
  let disposed = false

  function verifyFolder(info) {
    if (!sameEntry(directory, info)) throw unavailable()
    if (process.platform === "win32") return
    if (info.uid !== BigInt(process.geteuid()) || (info.mode & 0o7777n) !== 0o700n)
      throw unavailable()
  }

  function remove(created) {
    if (disposed) return
    disposed = true
    try {
      if (!sameEntry(directory, lstatSync(folder, stat)) || realpathSync.native(folder) !== folder)
        return
      const current = lstatSync(path, stat)
      if (current) {
        if (!sameEntry(created, current) || created.mtimeNs !== current.mtimeNs) return
        unlinkSync(path)
      }
      rmdirSync(folder)
    } catch {}
  }

  return { path, remove, policy: { verifyAncestors() {}, verifyFolder } }
}

function sameEntry(original, current) {
  return (
    original &&
    current &&
    original.dev === current.dev &&
    original.ino === current.ino &&
    original.birthtimeNs === current.birthtimeNs
  )
}

function copyTransfer(file, download, verify, signal, controller, beforePublish) {
  async function wait(operation) {
    signal.throwIfAborted()
    const interrupted = Promise.withResolvers()
    const stop = () => interrupted.reject(unavailable())
    signal.addEventListener("abort", stop, { once: true })
    const timer = setTimeout(() => controller.abort(), inactivity)
    try {
      return await Promise.race([Promise.try(operation), interrupted.promise])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
    }
  }

  async function revalidate() {
    if ((await wait(verify)) === false) throw unavailable()
    signal.throwIfAborted()
  }

  async function request() {
    const response = await download(file.fileId, false, signal, file.sizeBytes)
    if (signal.aborted) {
      void response.body?.cancel().catch(() => {})
      throw unavailable()
    }
    return response
  }

  async function write(output) {
    await revalidate()
    const response = await wait(request)
    try {
      signal.throwIfAborted()
      if (!matchesResponse(response, file)) throw unavailable()
      await stream(response.body, file, output, wait, signal)
    } catch {
      void response.body?.cancel().catch(() => {})
      throw unavailable()
    }
  }

  async function confirm() {
    if (beforePublish) await wait(beforePublish)
    await revalidate()
  }

  return { length: file.sizeBytes, write, verify: confirm, signal }
}

function matchesResponse(response, { name, sizeBytes, mimeType }) {
  const { headers } = response
  const disposition = headers.get("content-disposition")
  return (
    response.status === 200 &&
    response.redirected === false &&
    !response.bodyUsed &&
    response.body &&
    !headers.has("content-range") &&
    !headers.has("content-encoding") &&
    !headers.has("transfer-encoding") &&
    headers.get("content-length") === String(sizeBytes) &&
    headers.get("content-type") === mimeType &&
    (disposition === null || disposition === "inline; filename*=UTF-8''" + encodeURIComponent(name))
  )
}

function sourceReader(body) {
  try {
    const reader = body.getReader({ mode: "byob" })
    return {
      reader,
      read: (remaining) => reader.read(new Uint8Array(Math.min(readSize, remaining + 1)))
    }
  } catch {
    const reader = body.getReader()
    return { reader, read: () => reader.read() }
  }
}

async function stream(body, file, output, wait, signal) {
  const { reader, read } = sourceReader(body)
  const pdf =
    file.mimeType.toLowerCase() === "application/pdf" || extname(file.name).toLowerCase() === ".pdf"
  let offset = 0
  try {
    while (true) {
      const remaining = file.sizeBytes - offset
      const { done, value } = await wait(() => read(remaining))
      signal.throwIfAborted()
      if (done) break
      if (!validChunk(value, remaining)) throw unavailable()

      const bytes = Buffer.from(value)
      if (pdf) checkHeader(bytes, offset)
      await output.writeFile(bytes, { signal })
      offset += bytes.length
    }
    if (offset !== file.sizeBytes || (pdf && offset < pdfHeader.length)) throw unavailable()
  } finally {
    reader.releaseLock()
  }
}

function validChunk(value, remaining) {
  return (
    value instanceof Uint8Array &&
    value.length > 0 &&
    value.length <= remaining &&
    value.length <= chunkLimit
  )
}

function checkHeader(bytes, offset) {
  for (let i = 0; i < bytes.length && offset + i < pdfHeader.length; i++) {
    if (bytes[i] !== pdfHeader[offset + i]) throw unavailable()
  }
}
