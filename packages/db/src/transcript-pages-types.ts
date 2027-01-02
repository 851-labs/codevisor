import type { TranscriptBodyPage, TranscriptItemDetails, TranscriptPage } from "@codevisor/api"
import type { Effect } from "effect"

import type { DatabaseError } from "./errors.js"

export interface TranscriptPagesService {
  readonly getTranscriptPage: (
    sessionId: string,
    before: number | string | undefined,
    limit: number,
    forward?: boolean
  ) => Effect.Effect<TranscriptPage, DatabaseError>
  readonly getTranscriptRecordPosition: (
    sessionId: string,
    recordId: string
  ) => Effect.Effect<number | undefined, DatabaseError>
  readonly getTranscriptItemDetails: (
    sessionId: string,
    itemId: string,
    after?: string
  ) => Effect.Effect<TranscriptItemDetails | undefined, DatabaseError>
  readonly getTranscriptBodyPage: (
    sessionId: string,
    itemId: string,
    key: string,
    field: string,
    position: number
  ) => Effect.Effect<TranscriptBodyPage | undefined, DatabaseError>
}
