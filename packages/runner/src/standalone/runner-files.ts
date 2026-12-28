import { createHash, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { mkdir, mkdtemp, rm, readdir, stat, readFile } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"

import type { PromptAttachmentInput } from "@codevisor/agent-runtime"
import { MAX_UPLOAD_BYTES, type AttachmentRef, type FileMetadata } from "@codevisor/api"
import { mediaPreview } from "@codevisor/files"
import { HttpFailure, requestedByteRange, writeJson } from "@codevisor/machine-routes"

import type { UploadClientOptions } from "./chat-upload-client.js"
import { partBytes, runnerFileStore } from "./runner-file-store.js"

const filename = (raw: string) =>
  Array.from(
    raw
      .replace(/[\\/:\p{Cc}]/gu, "_")
      .trim()
      .replace(/^\.+/, "")
  )
    .slice(0, 60)
    .join("") || "attachment"
const mime = (value: string) =>
  /^[\w.+-]+\/[\w.+-]+$/.test(value) && value.length <= 255
    ? value.toLowerCase()
    : "application/octet-stream"
const tooLarge = () => new HttpFailure(413, "Attachment too large")

export const makeRunnerFiles = (
  cloud: UploadClientOptions,
  sandbox: string,
  secret: string,
  root: string
) => {
  const store = runnerFileStore(cloud, sandbox, secret)
  const parent = join(root, "runner-files")
  const uploaded = new Map<string, { file: FileMetadata; path: string }>()
  let nextSweep = 0
  const sweep = async () => {
    const now = Date.now()
    if (now < nextSweep) return
    nextSweep = now + 3600000
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("file-")) continue
      const path = join(parent, entry.name)
      if ((await stat(path)).mtimeMs < now - 86400000)
        await rm(path, { recursive: true, force: true })
    }
  }
  const directory = async () => {
    await mkdir(parent, { recursive: true, mode: 0o700 })
    await sweep().catch(() => undefined)
    return mkdtemp(join(parent, "file-"))
  }
  const save = async (
    input: AsyncIterable<Buffer>,
    rawName: string,
    mimeType: string,
    keep = false
  ): Promise<FileMetadata> => {
    const name = filename(rawName)
    const temp = await directory()
    const path = join(temp, name)
    try {
      const hash = createHash("sha256")
      let sizeBytes = 0
      async function* limited() {
        for await (const chunk of input) {
          sizeBytes += chunk.length
          if (sizeBytes > MAX_UPLOAD_BYTES) throw tooLarge()
          hash.update(chunk)
          yield chunk
        }
      }
      await pipeline(limited(), createWriteStream(path, { flags: "wx", mode: 0o600 }))
      const file: FileMetadata = {
        id: randomUUID(),
        name,
        mimeType,
        sizeBytes,
        sha256: hash.digest("hex"),
        kind: mimeType.startsWith("image/") ? "image" : "file",
        createdAt: new Date().toISOString()
      }
      const preview = await mediaPreview(path, mimeType, temp, file.sha256).catch(() => undefined)
      await store.upload(
        file,
        createReadStream(path, { highWaterMark: partBytes }),
        preview && preview.length <= partBytes ? preview : undefined
      )
      if (keep) {
        if (uploaded.size >= 64) uploaded.delete(uploaded.keys().next().value!)
        uploaded.set(file.id, { file, path })
      } else await rm(temp, { recursive: true, force: true })
      return file
    } catch (cause) {
      await rm(temp, { recursive: true, force: true })
      throw cause
    }
  }
  const request = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    if (req.method === "POST" && url.pathname === "/v1/files") {
      if (Number(req.headers["content-length"]) > MAX_UPLOAD_BYTES) throw tooLarge()
      const file = await save(
        req,
        url.searchParams.get("name") ?? "attachment",
        mime(req.headers["content-type"]?.split(";")[0]?.trim() ?? ""),
        true
      )
      writeJson(res, 201, file)
      return true
    }
    const match = /^\/v1\/files\/([^/]+)$/.exec(url.pathname)
    if (!match || (req.method !== "GET" && req.method !== "HEAD")) return false
    const entry = await store.load(match[1]!)
    const thumbnail = url.searchParams.get("preview") === "1"
    if (thumbnail && !entry.preview) throw new HttpFailure(404, "No preview available")
    const size = thumbnail ? entry.preview : entry.file.sizeBytes
    const range = requestedByteRange(req.headers.range, size)
    if (range === "invalid") {
      res.writeHead(416, { "Content-Range": "bytes */" + String(size) }).end()
      return true
    }
    const { start, end } = range ?? { start: 0, end: size - 1 }
    res.writeHead(range ? 206 : 200, {
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Type": thumbnail ? "image/png" : entry.file.mimeType,
      "Content-Length": end - start + 1,
      "X-Content-Type-Options": "nosniff",
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {})
    })
    if (req.method === "HEAD") res.end()
    else await pipeline(store.read(entry, thumbnail, start, end), res)
    return true
  }
  const resolve = async (id: string) => {
    const staged = uploaded.get(id)
    uploaded.delete(id)
    if (staged) {
      const verified = await digest(staged.path).catch(() => undefined)
      if (verified === staged.file.sha256) return staged
    }
    const entry = await store.load(id)
    const { file } = entry
    const temp = await directory()
    const path = join(temp, filename(file.name))
    const hash = createHash("sha256")
    async function* checked() {
      for await (const chunk of store.read(entry, false, 0, file.sizeBytes - 1)) {
        hash.update(chunk)
        yield chunk
      }
      if (hash.digest("hex") !== file.sha256) throw new HttpFailure(502, "Damaged attachment")
    }
    try {
      await pipeline(checked(), createWriteStream(path, { flags: "wx", mode: 0o600 }))
      return { file, path }
    } catch (cause) {
      await rm(temp, { recursive: true, force: true })
      throw cause
    }
  }
  const attachments = async (refs: ReadonlyArray<AttachmentRef>) => {
    const result: PromptAttachmentInput[] = []
    let inlineBudget = 8 * partBytes
    for (const ref of refs) {
      const { file, path } = await resolve(ref.fileId)
      const { name, mimeType, kind, sizeBytes } = file
      const input = { path, name, mimeType, kind, sizeBytes }
      if (kind === "image" && sizeBytes <= Math.min(inlineBudget, 4 * partBytes)) {
        inlineBudget -= sizeBytes
        result.push({ ...input, inline: { mimeType, data: await readFile(path) } })
      } else result.push(input)
    }
    return result
  }
  const persist: import("@codevisor/mcp/sandbox-results").SandboxArtifactPersistence["persist"] =
    async ({ data, mimeType }) => {
      const suffix = mimeType.split("/")[1]?.match(/^[a-z0-9]+$/i)?.[0] ?? "bin"
      const input = async function* () {
        yield data
      }
      const {
        id: fileId,
        name,
        sizeBytes,
        kind
      } = await save(input(), "artifact." + suffix, mimeType, true)
      const { path } = await resolve(fileId)
      return { fileId, path, name, sizeBytes, kind, mimeType }
    }
  return { request, attachments, save, persist, dataDir: root }
}

const digest = async (path: string) => {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}
