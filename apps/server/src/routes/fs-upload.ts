import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname } from "node:path"
import { PassThrough, type Readable } from "node:stream"

import type { UploadConflict } from "@codevisor/files"

import { HttpFailure, writeJson, type CodevisorServerServices } from "../server-context.js"
import { stringField } from "../unknown-values.js"
import { expandFsPath, fileFailure } from "./fs-paths.js"

export const receiveFilesystemFile = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  const target = await expandFsPath(services.files, url.searchParams.get("path") ?? "")
  const conflict = uploadConflict(url)

  await services.files
    .makeFolder(dirname(target), false)
    .catch((cause: unknown) => throwFilesystemWriteFailure(dirname(target), cause))
  const path = await services.files
    .receiveFile(target, uploadBody(request), conflict)
    .catch((cause: unknown) => throwFilesystemWriteFailure(target, cause))

  writeJson(response, 201, { path })
  return true
}

const uploadConflict = (url: URL): UploadConflict => {
  const requested = url.searchParams.get("conflict") ?? "keepBoth"
  if (requested === "keepBoth" || requested === "replace") return requested
  throw new HttpFailure(400, `Unknown conflict option: ${requested}`, "invalid_conflict")
}

const uploadBody = (request: IncomingMessage): Readable => {
  const body = new PassThrough()
  request.pipe(body)
  request.once("close", () => {
    if (!request.complete) body.destroy(new Error("The upload stopped before it finished"))
  })
  return body
}

const throwFilesystemWriteFailure = (path: string, cause: unknown): never => {
  const code = stringField(cause, "code") ?? ""
  if (["EACCES", "EPERM", "EROFS"].includes(code)) {
    throw new HttpFailure(403, `Permission denied: ${path}`, "permission_denied")
  }
  if (["EEXIST", "ENOTDIR", "EISDIR", "ENOTEMPTY"].includes(code)) {
    throw new HttpFailure(409, `Something is in the way: ${path}`, "path_conflict")
  }
  if (["ENOSPC", "EDQUOT"].includes(code)) {
    throw new HttpFailure(507, `Not enough disk space for ${path}`, "no_space")
  }
  throw fileFailure(cause)
}
