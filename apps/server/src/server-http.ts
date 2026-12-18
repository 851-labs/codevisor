import type { IncomingMessage, ServerResponse } from "node:http"

import type { Project, ProjectLocation } from "@codevisor/api"
import { AttachmentStoreError, DatabaseError, isMissingRecord } from "@codevisor/db"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { SharedCredentialError } from "@codevisor/harness-manager"
import { failureMessage, HttpFailure, run, writeJson } from "@codevisor/machine-routes"
import { McpSetupError, NativeMcpError } from "@codevisor/mcp"
import { SkillsError } from "@codevisor/skills"
import { CloneError, GitError, type CheckoutService } from "@codevisor/worktrees"

import { routeTag } from "./infra/diagnostics/route-tag.js"
import { reportServerError } from "./infra/diagnostics/server-diagnostics.js"
import type { CodevisorServerConfig } from "./server-context-types.js"
import { errorCode } from "./unknown-values.js"

/* v8 ignore next 3 */
export const swallowError = (): undefined => {
  return undefined
}

export const authorize = async (
  db: CodevisorDatabaseService,
  config: CodevisorServerConfig,
  request: IncomingMessage
): Promise<void> => {
  if (!config.auth.requireBearerToken) {
    return
  }
  if (config.auth.allowLocalhostWithoutAuth && isDirectLocalRequest(request)) {
    return
  }
  const token = parseBearerToken(request.headers.authorization)
  if (token !== undefined && (await run(db.verifyBearerToken(token)))) {
    return
  }
  throw new HttpFailure(401, "Unauthorized")
}

export const getProjectOrFail = async (
  db: CodevisorDatabaseService,
  projectId: string
): Promise<Project> => {
  const wanted = projectId.toLowerCase()
  const project = (await run(db.listProjects)).find(
    (candidate) => candidate.id.toLowerCase() === wanted
  )
  if (project === undefined) {
    throw new HttpFailure(404, `Project not found: ${projectId}`)
  }
  return project
}

export const localLocationOrFail = (serverId: string, project: Project): ProjectLocation => {
  const location = project.locations.find((candidate) => candidate.serverId === serverId)
  if (location === undefined) {
    throw new HttpFailure(400, `Project has no folder on this machine: ${project.id}`)
  }
  return location
}

export const existingDirectoryIn = async (
  checkouts: CheckoutService,
  folderPath: string | null
): Promise<string | undefined> => {
  if (folderPath === null || folderPath.length === 0) return undefined

  const [found] = await checkouts.existingDirectories([folderPath])
  return found
}

export const assertLocationFolderExists = async (
  checkouts: CheckoutService,
  location: ProjectLocation
): Promise<void> => {
  if ((await existingDirectoryIn(checkouts, location.folderPath)) === undefined) {
    throw new HttpFailure(400, `Project folder does not exist: ${location.folderPath}`)
  }
}

export { appendAndPublish } from "./routes/mac-chat-store.js"
export {
  failureMessage,
  HttpFailure,
  readJson,
  readSchema,
  run,
  writeJson
} from "@codevisor/machine-routes"

const skillsFailureStatus = (cause: SkillsError) => {
  if (cause.code === "invalid") return 400
  if (cause.code === "notFound") return 404
  return 409
}

const nativeMcpFailureStatus = (cause: NativeMcpError) => {
  if (cause.code === "notFound") return 404
  if (cause.code === "conflict") return 409
  return 422
}

export const writeFailure = (response: ServerResponse, cause: unknown): void => {
  /* v8 ignore next */
  if (response.headersSent) {
    response.end()
    return
  }
  if (response.req?.aborted && errorCode(cause) === "ECONNRESET") return
  if (isMissingRecord(cause)) {
    writeJson(response, 404, { error: cause.message })
    return
  }
  if (cause instanceof McpSetupError) {
    writeJson(response, cause.reason === "executable" ? 422 : 409, { error: cause.message })
    return
  }
  if (cause instanceof SharedCredentialError) {
    if (cause.reason === "offline")
      writeJson(response, 503, { error: cause.message, code: "accountSyncOffline" })
    else writeJson(response, 409, { error: cause.message })
    return
  }
  if (cause instanceof HttpFailure) {
    writeJson(response, cause.status, {
      error: cause.message,
      ...(cause.code === undefined ? {} : { code: cause.code }),
      ...(cause.details === undefined ? {} : { details: cause.details })
    })
    return
  }
  if (cause instanceof AttachmentStoreError) {
    writeUnexpectedFailure(response, cause, cause.message)
    return
  }
  if (cause instanceof SkillsError) {
    const status = skillsFailureStatus(cause)
    writeJson(response, status, { code: cause.code, error: cause.message })
    return
  }
  if (cause instanceof NativeMcpError) {
    const status = nativeMcpFailureStatus(cause)
    writeJson(response, status, { code: cause.code, error: cause.message })
    return
  }
  if (cause instanceof CloneError) {
    writeJson(response, 422, {
      error: cause.message,
      /* v8 ignore next */
      ...(cause.code === undefined ? {} : { code: cause.code })
    })
    return
  }
  /* v8 ignore next 3 */
  if (cause instanceof GitError) {
    writeJson(response, 422, { error: cause.message })
    return
  }
  writeUnexpectedFailure(response, cause, failureMessage(cause))
}

export const parseRequestUrl = (request: IncomingMessage): URL => {
  /* v8 ignore next */
  return new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`)
}

const canonicalIdResources = new Set(["sessions", "agents", "projects", "workspaces", "worktrees"])

const canonicalRouteCapture = (previousPatternPart: string | undefined, value: string): string =>
  previousPatternPart !== undefined && canonicalIdResources.has(previousPatternPart)
    ? value.toLowerCase()
    : value

const decodeRoutePart = (part: string): string => {
  try {
    return decodeURIComponent(part)
  } catch (cause) {
    if (cause instanceof URIError) throw new HttpFailure(400, cause.message)
    throw cause
  }
}

export const matchRoute = (pathname: string, pattern: string): string | undefined => {
  const pathParts = pathname.split("/").filter(Boolean)
  const patternParts = pattern.split("/").filter(Boolean)
  if (pathParts.length !== patternParts.length) {
    return undefined
  }
  let captured: string | undefined
  for (const [index, pathPart] of pathParts.entries()) {
    const patternPart = patternParts[index]
    if (patternPart?.startsWith(":")) {
      captured = canonicalRouteCapture(patternParts[index - 1], decodeRoutePart(pathPart))
    } else if (patternPart !== pathPart) {
      return undefined
    }
  }
  return captured
}

export const matchRouteParams = (
  pathname: string,
  pattern: string
): Record<string, string> | undefined => {
  const pathParts = pathname.split("/").filter(Boolean)
  const patternParts = pattern.split("/").filter(Boolean)
  if (pathParts.length !== patternParts.length) {
    return undefined
  }
  const params: Record<string, string> = {}
  for (const [index, pathPart] of pathParts.entries()) {
    const patternPart = patternParts[index]
    if (patternPart?.startsWith(":")) {
      params[patternPart.slice(1)] = canonicalRouteCapture(
        patternParts[index - 1],
        decodeRoutePart(pathPart)
      )
    } else if (patternPart !== pathPart) {
      return undefined
    }
  }
  return params
}

const parseBearerToken = (header: string | undefined): string | undefined => {
  if (header === undefined || !header.startsWith("Bearer ")) {
    return undefined
  }
  return header.slice("Bearer ".length)
}

const localhostAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

export const isDirectLocalRequest = (request: IncomingMessage): boolean => {
  if (!localhostAddresses.has(request.socket.remoteAddress ?? "")) return false
  return !Object.keys(request.headers).some(
    (name) =>
      name === "forwarded" ||
      name === "via" ||
      name === "x-real-ip" ||
      name.startsWith("x-forwarded-")
  )
}

export class BoundedBody {
  private readonly chunks: Buffer[] = []
  private size = 0

  constructor(private readonly maxBytes: number) {}

  accept(chunk: Buffer): boolean {
    this.size += Buffer.byteLength(chunk)
    if (this.size > this.maxBytes) return false
    this.chunks.push(Buffer.from(chunk))
    return true
  }

  bytes(): Buffer<ArrayBuffer> {
    return Buffer.concat(this.chunks)
  }

  text(): string {
    return this.bytes().toString("utf8")
  }
}

const writeUnexpectedFailure = (
  response: ServerResponse,
  cause: unknown,
  message: string
): void => {
  const route = routeTag(response.req)
  if (cause instanceof DatabaseError) {
    reportServerError(cause, {
      component: "http",
      groupBy: `database:${cause.operation}`,
      tags: { route, operation: cause.operation }
    })
  } else {
    reportServerError(cause, { component: "http", tags: { route } })
  }
  writeJson(response, 500, { error: message })
}
