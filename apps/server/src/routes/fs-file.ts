import type { IncomingMessage, ServerResponse } from "node:http"
import { basename, extname, isAbsolute, resolve as resolvePath } from "node:path"
import { fileURLToPath } from "node:url"

import type { PathInfo } from "@codevisor/files"

import {
  HttpFailure,
  requestedByteRange,
  run,
  type ByteRange,
  type CodevisorServerServices
} from "../server-context.js"
import { stringField } from "../unknown-values.js"
import { expandMachineHome } from "./fs-paths.js"
import { servedMediaPreview } from "./media-preview-response.js"

const filesystemMimeTypes: Readonly<Record<string, string>> = {
  ".aac": "audio/aac",
  ".aiff": "audio/aiff",
  ".avi": "video/x-msvideo",
  ".bmp": "image/bmp",
  ".csv": "text/csv",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".m4a": "audio/mp4",
  ".m4v": "video/mp4",
  ".md": "text/markdown",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".svg": "image/svg+xml",
  ".tiff": "image/tiff",
  ".tsv": "text/tab-separated-values",
  ".txt": "text/plain",
  ".wav": "audio/wav",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xml": "application/xml",
  ".zip": "application/zip"
}

export const filesystemMimeType = (path: string): string =>
  filesystemMimeTypes[extname(path).toLowerCase()] ?? "application/octet-stream"

const expandRequestedFilePath = async (
  services: CodevisorServerServices,
  url: URL
): Promise<string> => {
  const requested = url.searchParams.get("path")
  if (requested === null || requested.length === 0) {
    throw new HttpFailure(400, "File path is required", "invalid_path")
  }
  if (!requested.startsWith("file://")) return expandMachineHome(services.files, requested)
  try {
    return fileURLToPath(requested)
  } catch {
    throw new HttpFailure(400, `Invalid file URL: ${requested}`, "invalid_path")
  }
}

const throwFilesystemFileFailure = (path: string, lastError: unknown): never => {
  /* v8 ignore next */
  const code = stringField(lastError, "code") ?? ""
  if (code === "ENOENT") {
    throw new HttpFailure(404, `No such file: ${path}`, "not_found")
  }
  if (["EACCES", "EPERM"].includes(code)) {
    throw new HttpFailure(403, `Permission denied: ${path}`, "permission_denied")
  }
  if (code === "EISDIR") {
    throw new HttpFailure(400, `Not a file: ${path}`, "not_a_file")
  }
  throw lastError
}

const serveFilesystemPreview = async (
  services: CodevisorServerServices,
  response: ServerResponse,
  resolved: string,
  info: PathInfo
): Promise<boolean> => {
  const preview = await servedMediaPreview(() =>
    services.files.preview(
      resolved,
      filesystemMimeType(resolved),
      `${resolved}:${info.size}:${info.mtimeMs}`
    )
  )
  response.writeHead(200, {
    "Content-Type": "image/png",
    "Content-Length": preview.length,
    "Cache-Control": "private, no-store"
  })
  response.end(preview)
  return true
}

const writeFilesystemFileHeaders = (
  response: ServerResponse,
  resolved: string,
  info: PathInfo,
  range: ByteRange | undefined,
  contentLength: number
): void => {
  const entityTag = `"${info.size.toString(16)}-${Math.round(info.mtimeMs * 1_000).toString(16)}"`
  response.writeHead(range === undefined ? 200 : 206, {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(basename(resolved))}`,
    "Content-Length": contentLength,
    ETag: entityTag,
    ...(range === undefined
      ? {}
      : { "Content-Range": `bytes ${range.start}-${range.end}/${info.size}` }),
    "Content-Type": filesystemMimeType(resolved),
    "Last-Modified": new Date(info.mtimeMs).toUTCString()
  })
}

const streamFilesystemFile = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse,
  resolved: string,
  info: PathInfo
): Promise<boolean> => {
  const range = requestedByteRange(request.headers.range, info.size)
  if (range === "invalid") {
    response.writeHead(416, {
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes */${info.size}`
    })
    response.end()
    return true
  }
  const contentLength = range === undefined ? info.size : range.end - range.start + 1
  if (request.method === "HEAD") {
    writeFilesystemFileHeaders(response, resolved, info, range, contentLength)
    response.end()
    return true
  }
  const bytes = await services.files.readBytes(resolved, range)
  writeFilesystemFileHeaders(response, resolved, info, range, contentLength)
  /* v8 ignore next */
  bytes.once("error", (cause) => response.destroy(cause))
  response.once("close", () => bytes.destroy())
  bytes.pipe(response)
  return true
}

const sessionDirectory = async (services: CodevisorServerServices, url: URL): Promise<string> => {
  const sessionId = url.searchParams.get("sessionId")
  if (sessionId === null || sessionId.length === 0) {
    throw new HttpFailure(400, "sessionId is required for a relative file path", "invalid_path")
  }
  const session = await run(services.db.getSessionSummary(sessionId.toLowerCase()))
  /* v8 ignore next */
  if (session.cwd === undefined) {
    throw new HttpFailure(409, `Session has no working directory: ${sessionId}`, "missing_cwd")
  }
  return session.cwd
}

interface ResolvedFile {
  readonly path: string
  readonly info: PathInfo
}

const resolveFile = async (
  services: CodevisorServerServices,
  path: string
): Promise<ResolvedFile> => {
  const fallbacks = [
    path.replace(/#L\d+(?:-L?\d+)?$/, ""),
    path.replace(/:\d+(?::\d+)?$/, "")
  ].filter((candidate, index, values) => candidate !== path && values.indexOf(candidate) === index)
  let lastError: unknown
  for (const candidate of [path, ...fallbacks]) {
    try {
      const info = await services.files.pathInfo(candidate)
      if (info.kind === "file") return { path: candidate, info }
      lastError = Object.assign(new Error(`Not a file: ${candidate}`), { code: "EISDIR" })
    } catch (cause) {
      lastError = cause
    }
  }
  return throwFilesystemFileFailure(path, lastError)
}

const requestBase = async (
  services: CodevisorServerServices,
  url: URL,
  expanded: string
): Promise<string> => {
  if (isAbsolute(expanded)) return "/"
  return sessionDirectory(services, url)
}

export const serveFilesystemFile = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  const expanded = await expandRequestedFilePath(services, url)
  const { path: resolved, info } = await resolveFile(
    services,
    resolvePath(await requestBase(services, url, expanded), expanded)
  )

  if (request.method === "GET" && url.searchParams.get("preview") === "1")
    return serveFilesystemPreview(services, response, resolved, info)
  return streamFilesystemFile(services, request, response, resolved, info)
}
