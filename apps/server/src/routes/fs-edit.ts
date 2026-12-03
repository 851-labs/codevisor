import type { IncomingMessage, ServerResponse } from "node:http"
import { dirname } from "node:path"

import { FsDeleteRequest, FsMoveRequest } from "@codevisor/api"

import {
  HttpFailure,
  readSchema,
  writeJson,
  type CodevisorServerServices
} from "../server-context.js"
import { stringField } from "../unknown-values.js"
import { expandFsPath, fileFailure } from "./fs-paths.js"

export const moveFilesystemItem = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  const body = await readSchema(request, FsMoveRequest)
  const from = await expandFsPath(services.files, body.from)
  const to = await expandFsPath(services.files, body.to)

  await services.files.moveItem(from, to).catch((cause: unknown) => throwEditFailure(from, cause))

  writeJson(response, 200, { path: to })
  return true
}

export const deleteFilesystemItems = async (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> => {
  const body = await readSchema(request, FsDeleteRequest)
  const paths = await Promise.all(body.paths.map((path) => expandFsPath(services.files, path)))
  const home = await services.files.homeDirectory()
  for (const path of paths) refuseProtectedPath(path, home)

  for (const path of paths) {
    await services.files.deleteItem(path).catch((cause: unknown) => throwEditFailure(path, cause))
  }

  writeJson(response, 200, { deleted: paths })
  return true
}

const refuseProtectedPath = (path: string, home: string): void => {
  const isProtected = path === dirname(path) || path === home
  if (isProtected) throw new HttpFailure(400, `Refusing to delete ${path}`, "protected_path")
}

const throwEditFailure = (path: string, cause: unknown): never => {
  const code = stringField(cause, "code") ?? ""
  if (code === "ENOENT") throw new HttpFailure(404, `No such file or folder: ${path}`, "not_found")
  if (["EACCES", "EPERM", "EROFS"].includes(code)) {
    throw new HttpFailure(403, `Permission denied: ${path}`, "permission_denied")
  }
  if (["EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR", "EINVAL", "EXDEV"].includes(code)) {
    throw new HttpFailure(409, `Can't move ${path} there`, "path_conflict")
  }
  throw fileFailure(cause)
}
