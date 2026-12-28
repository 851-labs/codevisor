import { SessionGoal } from "@codevisor/api"
import type { CloudQueries } from "@codevisor/cloud-db"
import { Schema } from "effect"

import { decodeAttention } from "./chat-attention.js"
import { loadSession, type SessionAccess } from "./machine-session.js"
import { assertOpenAgent } from "./runner-agent-archive.js"

export const readRunnerControls = async (tx: CloudQueries, access: SessionAccess) => {
  const { chat, runnerStart, session, values } = await loadSession(tx, access, "share")
  assertOpenAgent(session)

  const goal = values.values.goalState
  return {
    start: runnerStart,
    hasHistory: chat.nextPosition > 0,
    modeId: decodeAttention(chat.attention).state.currentModeId,
    goal: goal ? decodeGoal(JSON.parse(goal)) : null
  }
}

const decodeGoal = Schema.decodeUnknownSync(SessionGoal)
