import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname } from "node:path"

import { FsMkdirRequest, type FsListResponse } from "@codevisor/api"

import {
  HttpFailure,
  readSchema,
  writeJson,
  type CodevisorServerServices
} from "../server-context.js"
import { stringField } from "../unknown-values.js"
import { routeFileDocuments } from "./file-documents.js"
import { sendFilesystemArchive } from "./fs-archive.js"
import { deleteFilesystemItems, moveFilesystemItem } from "./fs-edit.js"
import { serveFilesystemFile } from "./fs-file.js"
import { expandFsPath, fileFailure } from "./fs-paths.js"
import { readTextFile } from "./fs-read.js"
import { receiveFilesystemFile } from "./fs-upload.js"
import { routeGitReview } from "./git-review.js"

export { filesystemMimeType } from "./fs-file.js"

export const routeFs = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  if (await routeFileDocuments(services.files, request, response, url)) return true
  if (await routeGitReview(services, request, response, url)) return true
  if (url.pathname === "/v1/fs/file" && (request.method === "GET" || request.method === "HEAD"))
    return serveFilesystemFile(services, request, response, url)
  if (url.pathname === "/v1/fs/file" && request.method === "PUT")
    return receiveFilesystemFile(services, request, response, url)
  if (url.pathname === "/v1/fs/archive" && request.method === "GET")
    return sendFilesystemArchive(services, request, response, url)
  if (url.pathname === "/v1/fs/read" && request.method === "GET")
    return readTextFile(services, response, url)
  if (url.pathname === "/v1/fs/move" && request.method === "POST")
    return moveFilesystemItem(services, request, response)
  if (url.pathname === "/v1/fs/delete" && request.method === "POST")
    return deleteFilesystemItems(services, request, response)
  if (url.pathname === "/v1/fs/mkdir" && request.method === "POST")
    return createFilesystemDirectory(services, request, response)
  if (request.method !== "GET" || url.pathname !== "/v1/fs/list") return false
  return listFilesystemDirectory(services, response, url)
}

const throwFilesystemMkdirFailure = (path: string, cause: unknown): never => {
  /* v8 ignore next */
  const code = stringField(cause, "code") ?? ""
  if (["EACCES", "EPERM"].includes(code)) {
    throw new HttpFailure(403, `Permission denied: ${path}`, "permission_denied")
  }
  /* v8 ignore next */
  if (["EEXIST", "ENOTDIR"].includes(code)) {
    throw new HttpFailure(409, `A file is in the way: ${path}`, "not_a_directory")
  }
  /* v8 ignore next 2 */
  throw fileFailure(cause)
}

const createFilesystemDirectory = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  const body = await readSchema(request, FsMkdirRequest)
  const requested = await expandFsPath(services.files, body.path)
  const path = await services.files
    .makeFolder(requested, body.conflict !== undefined)
    .catch((cause: unknown) => throwFilesystemMkdirFailure(requested, cause))
  writeJson(response, 201, { path })
  return true
}

const throwFilesystemListFailure = (path: string, cause: unknown): never => {
  /* v8 ignore next */
  const code = stringField(cause, "code") ?? ""
  if (code === "ENOENT") {
    throw new HttpFailure(404, `No such directory: ${path}`, "not_found")
  }
  if (["EACCES", "EPERM"].includes(code)) {
    throw new HttpFailure(403, `Permission denied: ${path}`, "permission_denied")
  }
  /* v8 ignore start */
  if (code === "ENOTDIR") {
    throw new HttpFailure(400, `Not a directory: ${path}`, "not_a_directory")
  }
  throw cause
  /* v8 ignore stop */
}

const listFilesystemDirectory = async (
  services: CodevisorServerServices,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  const requested = url.searchParams.get("path") ?? "~"
  const showHidden = url.searchParams.get("showHidden") === "true"
  const path = await expandFsPath(services.files, requested)
  const entries = await services.files
    .listFolders(path, showHidden)
    .catch((cause: unknown) => throwFilesystemListFailure(path, cause))
  const body: FsListResponse = {
    path,
    parent: path === "/" ? null : dirname(path),
    entries
  }
  writeJson(response, 200, body)
  return true
}
