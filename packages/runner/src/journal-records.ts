import { EventKind } from "@codevisor/api"
import { Schema } from "effect"

export const JournaledRuntimeEvent = Schema.Struct({
  kind: EventKind,
  subjectId: Schema.String,
  payload: Schema.Unknown
})

export const JournaledEvent = Schema.Struct({
  seq: Schema.Number,
  route: Schema.String,
  event: JournaledRuntimeEvent
})
export type JournaledEvent = typeof JournaledEvent.Type
