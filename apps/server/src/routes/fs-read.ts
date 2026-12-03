import type { ServerResponse } from "node:http"

import { HttpFailure, writeJson, type CodevisorServerServices } from "../server-context.js"
import { stringField } from "../unknown-values.js"
import { expandFsPath, fileFailure } from "./fs-paths.js"

export const READ_DEFAULT_LINES = 2_000

export const readTextFile = async (
  services: CodevisorServerServices,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  const path = await expandFsPath(services.files, url.searchParams.get("path") ?? "")
  const window = await services.files
    .readTextWindow(
      path,
      positiveInteger(url.searchParams.get("offset")) ?? 1,
      positiveInteger(url.searchParams.get("limit")) ?? READ_DEFAULT_LINES
    )
    .catch((cause: unknown) => throwReadFailure(path, cause))
  writeJson(response, 200, window)
  return true
}

const positiveInteger = (value: string | null): number | undefined => {
  const parsed = value === null ? Number.NaN : Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

const throwReadFailure = (path: string, cause: unknown): never => {
  const code = stringField(cause, "code") ?? ""
  if (code === "ENOENT") throw new HttpFailure(404, `No such file: ${path}`, "not_found")
  if (code === "EISDIR") throw new HttpFailure(400, `${path} is a folder`, "not_a_file")
  if (["EACCES", "EPERM"].includes(code)) {
    throw new HttpFailure(403, `Permission denied: ${path}`, "permission_denied")
  }
  throw fileFailure(cause)
}
