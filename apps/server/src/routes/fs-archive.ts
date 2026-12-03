import type { IncomingMessage, ServerResponse } from "node:http"
import { basename } from "node:path"
import type { Readable } from "node:stream"

import { HttpFailure, type CodevisorServerServices } from "../server-context.js"
import { stringField } from "../unknown-values.js"
import { expandFsPath } from "./fs-paths.js"

export const sendFilesystemArchive = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  const path = await expandFsPath(services.files, url.searchParams.get("path") ?? "")
  const archive = await services.files
    .archiveItem(path)
    .catch((cause: unknown) => throwArchiveFailure(path, cause))

  writeArchiveHead(response, path)
  streamUntilArchived(archive, response)
  stopArchivingWhenClientLeaves(archive, request, response)
  return true
}

const writeArchiveHead = (response: ServerResponse, path: string): void => {
  response.writeHead(200, {
    "content-type": "application/x-tar",
    "cache-control": "private, no-store",
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}.tar`
  })
}

const streamUntilArchived = (archive: Readable, response: ServerResponse): void => {
  archive.pipe(response, { end: false })
  archive.once("error", (cause) => response.destroy(cause))
  archive.once("end", () => response.end())
}

const stopArchivingWhenClientLeaves = (
  archive: Readable,
  request: IncomingMessage,
  response: ServerResponse
): void => {
  const stop = (): void => {
    if (!archive.readableEnded) archive.destroy()
  }
  request.once("aborted", stop)
  response.once("close", stop)
}

const throwArchiveFailure = (path: string, cause: unknown): never => {
  const code = stringField(cause, "code") ?? ""
  if (code === "ENOENT") throw new HttpFailure(404, `No such file or folder: ${path}`, "not_found")
  if (["EACCES", "EPERM"].includes(code)) {
    throw new HttpFailure(403, `Permission denied: ${path}`, "permission_denied")
  }
  throw cause
}
