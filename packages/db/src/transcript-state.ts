import { jsonRecord, projectTranscriptState as project } from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect } from "effect"

import type { SessionEventRow } from "./rows.js"
import { sqliteChatRows } from "./sqlite-chat-rows.js"

export {
  appendTranscriptText,
  readTranscriptText,
  textPatchForEvent,
  transcriptTextBlockSize
} from "./transcript-text-state.js"

export const projectTranscriptState = (
  db: Database.Database,
  event: SessionEventRow,
  itemId: string | undefined,
  payload = jsonRecord(JSON.parse(event.payload)) ?? {}
): void => Effect.runSync(project(sqliteChatRows(db, event.session_id), event, itemId, payload))
