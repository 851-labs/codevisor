import type { Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"

import { SecretStorageUnavailable } from "./secret-box.js"

export class SandboxFailure extends Error {
  override readonly name = "SandboxFailure"

  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    readonly code?: string,
    readonly details?: Readonly<Record<string, unknown>>
  ) {
    super(message)
  }
}

export const answerFailure = (c: Context, cause: unknown): Response => {
  c.header("Cache-Control", "no-store")
  if (cause instanceof SecretStorageUnavailable) return c.json({ error: cause.message }, 503)
  if (!(cause instanceof SandboxFailure)) throw cause
  return c.json(
    {
      error: cause.message,
      ...(cause.code === undefined ? {} : { code: cause.code }),
      ...(cause.details === undefined ? {} : { details: cause.details })
    },
    cause.status
  )
}

export const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
