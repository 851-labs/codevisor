import { FileError, MediaPreviewBusy } from "@codevisor/files"
import {
  CloneError,
  EnvFileError,
  GitError,
  GitMissingError,
  GitReviewError,
  PublishError
} from "@codevisor/worktrees"
import { Schema } from "effect"

export const ThrownError = Schema.Struct({
  name: Schema.String,
  message: Schema.String,
  fields: Schema.Record(Schema.String, Schema.Unknown)
})
export type ThrownError = typeof ThrownError.Type

type ErrorClass = abstract new (...args: never[]) => Error

const knownErrors: Readonly<Record<string, ErrorClass>> = {
  CloneError,
  EnvFileError,
  FileError,
  GitError,
  GitMissingError,
  GitReviewError,
  MediaPreviewBusy,
  PublishError
}

export const describeThrown = (cause: unknown): ThrownError => {
  if (!(cause instanceof Error)) return { name: "Error", message: String(cause), fields: {} }

  return { name: cause.name, message: cause.message, fields: ownFields(cause) }
}

export const reviveThrown = (thrown: ThrownError): Error => {
  const known = Object.hasOwn(knownErrors, thrown.name) ? knownErrors[thrown.name] : undefined
  const error: Error = Object.create(known?.prototype ?? Error.prototype)
  Object.assign(error, thrown.fields, { message: thrown.message, name: thrown.name })
  error.stack = `${thrown.name}: ${thrown.message}`
  return error
}

const ownFields = (error: Error): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(error).filter(
      ([key, value]) => key !== "stack" && key !== "cause" && isWireSafe(value)
    )
  )

const isWireSafe = (value: unknown): boolean =>
  value === null || ["string", "number", "boolean"].includes(typeof value)
