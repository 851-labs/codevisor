import { quietAttention, type AttentionState } from "@codevisor/chat-store"
import { Schema } from "effect"

const StoredAttention = Schema.Struct({
  revision: Schema.Number,
  turnActive: Schema.Boolean,
  runtimeState: Schema.Literals(["running", "idle", "requires_action"]),
  hasRuntimeState: Schema.Boolean,
  currentModeId: Schema.NullOr(Schema.String),
  pendingPlanApproval: Schema.Boolean,
  errored: Schema.Boolean,
  pendingFinish: Schema.Boolean,
  settleDueAt: Schema.NullOr(Schema.String),
  lastTurnFailure: Schema.NullOr(Schema.Literals(["error", "usageLimit"])),
  held: Schema.Boolean
})

export interface ChatAttention {
  readonly state: AttentionState
  readonly held: boolean
}

export const decodeAttention = (raw: string | null): ChatAttention => {
  if (raw === null) return { state: quietAttention, held: false }
  const { held, ...state } = Schema.decodeUnknownSync(StoredAttention)(JSON.parse(raw))
  return { state, held }
}

export const encodeAttention = ({ state, held }: ChatAttention) => ({
  attention: JSON.stringify({ ...state, held }),
  attentionSettleAt: state.pendingFinish && !state.turnActive ? state.settleDueAt : null
})

export const attentionSummary = (raw: string | null, lastSeenRevision: number) => {
  const { state } = decodeAttention(raw)
  return {
    revision: state.revision,
    lastSeenRevision,
    unread: Math.max(0, state.revision - lastSeenRevision),
    working: state.turnActive || state.pendingFinish,
    errored: state.errored,
    pendingPlanApproval: state.pendingPlanApproval,
    ...(state.lastTurnFailure === null ? {} : { lastTurnFailure: state.lastTurnFailure })
  }
}
