import { createService as createNodeService } from "@codevisor/db/src/create-service.js"
import { MissingRecord, attempt } from "@codevisor/db/src/errors.js"
import type {
  CodevisorDatabaseConfig,
  CodevisorDatabaseService
} from "@codevisor/db/src/service.js"
import Database from "better-sqlite3"
import { Effect } from "effect"

import { shaped, type Json } from "../app/reading.js"
import { Desk } from "./desk.mjs"

const bytesReturned = new Set(["getFileData", "getBrowserFavicon"])

export const createService = (
  sqlite: Database.Database,
  config: CodevisorDatabaseConfig
): CodevisorDatabaseService => {
  const node = createNodeService(sqlite, config)
  const desk = new Desk(sqlite.name, config.serverId)
  const service: Record<string, Json> = {}
  for (const [name, member] of Object.entries(node))
    service[name] = bridged(desk, config, name, member)
  service["writeTogether"] = (write: () => unknown) =>
    attempt("writeTogether", () => together(desk, write))
  service["close"] = Effect.sync(() => {
    desk.close()
    sqlite.close()
  })
  return Object.assign(node, service)
}

const bridged = (desk: Desk, config: CodevisorDatabaseConfig, name: string, member: Json) => {
  if (typeof member === "function") {
    return (...args: ReadonlyArray<unknown>) => ask(desk, config, name, args, () => member(...args))
  }
  return ask(desk, config, name, [], () => member)
}

const ask = (
  desk: Desk,
  config: CodevisorDatabaseConfig,
  name: string,
  args: ReadonlyArray<unknown>,
  onNode: () => Effect.Effect<unknown, unknown>
) =>
  Effect.suspend(() => {
    const reply = desk.call(name, args, config.onDataUpgradeProgress)
    if (reply.unknown) {
      if (process.env["CODEVISOR_BLOOD_DESK_TRACE"]) console.error(`node: ${name}`)
      return onNode()
    }
    return attempt(name, () => outcome(name, reply))
  })

const together = (desk: Desk, write: () => unknown) => {
  outcome("hold", desk.call("hold", []))
  let kept = false
  try {
    const written = write()
    kept = true
    return written
  } finally {
    outcome("letGo", desk.call("letGo", [kept]))
  }
}

const outcome = (name: string, reply: Reply) => {
  if (reply.failure !== undefined) throw thrown(reply.failure)
  if (name === "readRunnerEventReceipts") return new Map(Object.entries(reply.found ?? {}))
  if (name === "sessionWokenBy") return new Set(shaped<ReadonlyArray<string>>(reply.found))
  if (name === "storedFileReferences") return fileReferences(shaped<FileReferences>(reply.found))
  if (name === "getFileStorage" && reply.found !== undefined)
    return withBytes(shaped<Stored>(reply.found))
  if (name === "listFileStorage") return shaped<ReadonlyArray<Stored>>(reply.found).map(withBytes)
  if (bytesReturned.has(name) && typeof reply.found === "string")
    return Buffer.from(reply.found, "base64")
  return reply.found
}

const fileReferences = (found: FileReferences) => ({
  fileIds: new Set(found.fileIds),
  sha256s: new Set(found.sha256s)
})

const withBytes = (stored: Stored) => ({ ...stored, data: Buffer.from(stored.data, "base64") })

const thrown = (failure: Failure): Error => {
  if (failure.missing === "Session" || failure.missing === "Project") {
    const id = failure.message.slice(`${failure.missing} not found: `.length)
    return new MissingRecord(failure.missing, id)
  }
  if (failure.code !== "") return new Database.SqliteError(failure.message, failure.code)
  return new Error(failure.message)
}

interface FileReferences {
  readonly fileIds: ReadonlyArray<string>
  readonly sha256s: ReadonlyArray<string>
}

interface Stored {
  readonly data: string
}

interface Failure {
  readonly message: string
  readonly code: string
  readonly missing: string
}

interface Reply {
  readonly found?: unknown
  readonly unknown?: boolean
  readonly failure?: Failure
}
