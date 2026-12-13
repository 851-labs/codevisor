import type { AgentState, SessionSummary, TranscriptPage } from "@codevisor/api"
import { agentStateOf } from "@codevisor/chat-store"

export const agentState = (
  session: SessionSummary,
  page: Pick<TranscriptPage, "pendingQuestion">
): AgentState =>
  agentStateOf({
    errored: session.sidebarState === "errored",
    working: session.sidebarState === "inProgress",
    needsUser: session.actionRequired === true,
    pendingQuestion: page.pendingQuestion
  })
