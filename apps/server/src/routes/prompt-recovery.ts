import type { EventEnvelope, PromptQueueItem, SessionSummary, TranscriptPage } from "@codevisor/api"
import { transcriptOrigin } from "@codevisor/chat-core"
import { isAutomationQuestion } from "@codevisor/db"

import { queueRestartResumeOnce, restartNotice, taskDescriptions } from "../restart-notice.js"
import {
  appendAndPublish,
  run,
  sessionIsArchived,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import type { StartupWork } from "../startup-progress.js"
import { clearStoppedTasks } from "../stopped-tasks.js"

type RecoveryContext = {
  readonly services: CodevisorServerServices
  readonly fanout: EventFanout
  readonly serverId: string
}

type RecoverySnapshot = {
  readonly page: TranscriptPage
  readonly active: TranscriptPage["items"][number] | undefined
  readonly hasOrphanedTurn: boolean
  readonly hasOrphanedTasks: boolean
}

export const reconcileOrphanedSessionTurns = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  onWork: (work: StartupWork) => void = () => undefined
): Promise<void> => {
  const unsettled = await run(services.db.listUnsettledSessions)
  const context = { services, fanout, serverId }
  const total = unsettled.length
  for (const [index, id] of unsettled.entries()) {
    await reconcileSession(context, await run(services.db.getSessionSummary(id)))
    onWork({ id: "chats", name: "Checking unfinished chats", completed: index + 1, total })
  }
}

const reconcileSession = async (
  context: RecoveryContext,
  session: SessionSummary
): Promise<void> => {
  const { services, fanout, serverId } = context
  if (await sessionIsArchived(services, session)) {
    await run(services.db.closeStaleAssistantChatItems(session.id))
    await clearStoppedTasks(services, fanout, serverId, session.id)
    await run(services.db.retireSessionTurn(session.id))
    return
  }
  await run(services.db.releaseSteeredPromptQueueItems(session.id))
  const snapshot = await inspectSession(services, session.id)
  const processingPrompts = await reconcilePromptClaims(services, session.id)
  const { page, hasOrphanedTurn, hasOrphanedTasks } = snapshot
  if (page.pendingQuestion !== undefined && isAutomationQuestion(page.pendingQuestion)) {
    await cancelSetupPrompt(services, fanout, serverId, session.id, page.pendingQuestion)
  }
  if (!hasOrphanedTurn && !hasOrphanedTasks && processingPrompts.length === 0) return

  if (hasOrphanedTasks) await stopOrphanedTasks(context, session.id, page)
  if (processingPrompts.length > 0) {
    await restorePromptMessages(context, session.id, processingPrompts)
  }
  if (hasOrphanedTurn || processingPrompts.length > 0) {
    await recoverTerminalTurn(context, session.id, snapshot, processingPrompts)
  }
}

const isGeneratingAssistant = (item: TranscriptPage["items"][number] | undefined): boolean =>
  item?.role === "assistant" && item.isGenerating

const inspectSession = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<RecoverySnapshot> => {
  const page = await run(services.db.getTranscriptPage(sessionId, undefined, 1))
  const active = page.items.at(-1)
  const hasOrphanedTurn =
    isGeneratingAssistant(active) ||
    (page.pendingQuestion !== undefined && active?.stopReason === undefined)
  await run(
    services.db.closeStaleAssistantChatItems(sessionId, hasOrphanedTurn ? active?.id : undefined)
  )
  const hasOrphanedTasks = page.backgroundTasks!.length > 0
  return { page, active, hasOrphanedTurn, hasOrphanedTasks }
}

const reconcilePromptClaims = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<Array<PromptQueueItem>> => {
  const claimedPrompts = await run(services.db.listProcessingPromptQueue(sessionId))
  const processingPrompts: Array<PromptQueueItem> = []
  for (const item of claimedPrompts) {
    if (await run(services.db.hasTerminalAssistantAfterMessage(sessionId, item.id))) {
      await run(services.db.completePromptQueueItem(sessionId, item.id))
    } else {
      processingPrompts.push(item)
    }
  }
  return processingPrompts
}

const restorePromptMessages = async (
  { services, fanout, serverId }: RecoveryContext,
  sessionId: string,
  processingPrompts: ReadonlyArray<PromptQueueItem>
): Promise<void> => {
  for (const item of processingPrompts) {
    if (!(await run(services.db.hasConversationMessage(sessionId, item.id)))) {
      await restorePromptMessage(services, fanout, serverId, sessionId, item)
    }
  }
}

const recoverTerminalTurn = async (
  context: RecoveryContext,
  sessionId: string,
  { active, hasOrphanedTurn }: RecoverySnapshot,
  processingPrompts: ReadonlyArray<PromptQueueItem>
): Promise<void> => {
  const { services, fanout, serverId } = context
  let terminalTurnId = hasOrphanedTurn ? active!.turnId : undefined
  if (!hasOrphanedTurn && processingPrompts.length > 0) {
    terminalTurnId = `recovered-prompt:${processingPrompts[0]!.id}`
    await startRecoveredTurn(services, fanout, serverId, sessionId, terminalTurnId)
  }
  for (const item of processingPrompts) {
    await run(services.db.completePromptQueueItem(sessionId, item.id))
  }
  await settleRecoveredTurn(services, fanout, serverId, sessionId, terminalTurnId)
}

const cancelSetupPrompt = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  question: NonNullable<TranscriptPage["pendingQuestion"]>
): Promise<EventEnvelope> =>
  appendAndPublish(services.db, fanout, "session.output", sessionId, {
    outcome: "cancelled",
    questionId: question.questionId,
    questions: question.questions,
    sessionUpdate: "question_resolved",
    serverId
  })

const stopOrphanedTasks = async (
  { services, fanout, serverId }: RecoveryContext,
  sessionId: string,
  page: TranscriptPage
): Promise<void> => {
  const stoppedTasks = taskDescriptions(page.backgroundTasks!)
  await queueRestartResumeOnce(services, sessionId, restartNotice(stoppedTasks))
  await clearStoppedTasks(services, fanout, serverId, sessionId)
}

const restorePromptMessage = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  item: PromptQueueItem
): Promise<EventEnvelope> =>
  appendAndPublish(services.db, fanout, "session.output", sessionId, {
    role: "user",
    messageId: item.id,
    text: item.text,
    ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
    ...transcriptOrigin(item.origin),
    serverId
  })

const startRecoveredTurn = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  turnId: string
): Promise<EventEnvelope> =>
  appendAndPublish(services.db, fanout, "session.updated", sessionId, {
    initiatedBy: "user",
    turnId,
    turnState: "started",
    serverId
  })

const settleRecoveredTurn = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  turnId: string | undefined
): Promise<EventEnvelope> =>
  appendAndPublish(services.db, fanout, "session.updated", sessionId, {
    ...(turnId === undefined ? {} : { initiatedBy: "user", turnId, turnState: "ended" }),
    serverId,
    stopReason: "end_turn",
    stopKind: "interrupted"
  })
