import Database from "better-sqlite3"
import { Effect, Schema } from "effect"

import { timedDatabaseCall } from "./slow-calls.js"

export class DatabaseError extends Schema.TaggedErrorClass<DatabaseError>()("DatabaseError", {
  operation: Schema.String,
  missing: Schema.optional(Schema.Literals(["Session", "Project"])),
  sqliteCode: Schema.optional(Schema.String),
  message: Schema.String
}) {}

export class MissingRecord extends Error {
  constructor(
    readonly resource: "Session" | "Project",
    id: string
  ) {
    super(`${resource} not found: ${id}`)
  }
}

export const isMissingRecord = (cause: unknown): cause is DatabaseError & { missing: string } =>
  cause instanceof DatabaseError && cause.missing !== undefined

export const attempt = <A>(operation: string, run: () => A): Effect.Effect<A, DatabaseError> =>
  Effect.try({
    try: () => timedDatabaseCall(operation, run),
    catch: (cause) =>
      new DatabaseError({
        operation,
        ...(cause instanceof MissingRecord ? { missing: cause.resource } : {}),
        ...(cause instanceof Database.SqliteError ? { sqliteCode: cause.code } : {}),
        /* v8 ignore next */
        message: cause instanceof Error ? cause.message : String(cause)
      })
  })
