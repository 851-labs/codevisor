import type Database from "better-sqlite3"
import { Effect } from "effect"

import { makeAgentStartReceipts } from "./agent-start-receipts.js"
import { makeAssistantTextsService } from "./assistant-texts.js"
import { makeAuthService } from "./auth-service.js"
import { makeAutoResumeService } from "./auto-resume-service.js"
import { makeBotMessagesService } from "./bot-messages-service.js"
import { makeBotsService } from "./bots-service.js"
import { makeBrowserFaviconService } from "./browser-favicon-service.js"
import { makeBrowserStateService } from "./browser-state-service.js"
import { makeCheckoutsService } from "./checkouts-service.js"
import { makeCreatedAgentsService } from "./created-agents-service.js"
import { runDatabaseMigrations } from "./database-migrations.js"
import { makeDatabaseSpaceService } from "./database-space.js"
import { makeDeferredArchivesService } from "./deferred-archives.js"
import { attempt } from "./errors.js"
import { makeEventsService } from "./events-service.js"
import { makeFeedService } from "./feed-service.js"
import { makeFilesService } from "./files-service.js"
import { makeFleetBotsService } from "./fleet-bots-service.js"
import { makeFleetOutboxService } from "./fleet-outbox-service.js"
import { makeFreshAgentSessionsService } from "./fresh-agent-sessions-service.js"
import { makeHarnessService } from "./harness-service.js"
import { makeMachineSettingsService } from "./machine-settings-service.js"
import { makeMcpService } from "./mcp-service.js"
import { makeNavigationService } from "./navigation-service.js"
import { makePendingTextCapturesService } from "./pending-text-captures-service.js"
import { makePluginAppContextsService } from "./plugin-app-contexts-service.js"
import { makePluginEventSubscriptionsService } from "./plugin-event-subscriptions-service.js"
import { makePluginEventsService } from "./plugin-events-service.js"
import { makePluginSetupsService } from "./plugin-setups-service.js"
import { makeProjectsService } from "./projects-service.js"
import { makePromptQueueService } from "./prompt-queue-service.js"
import { makeRunnerEventReceiptsService } from "./runner-event-receipts-service.js"
import { makeSavedChatService } from "./saved-chat-service.js"
import { createServiceContext } from "./service-context.js"
import type { CodevisorDatabaseConfig, CodevisorDatabaseService } from "./service.js"
import { makeSessionAnnouncementsService } from "./session-announcements.js"
import { makeSessionErasureService } from "./session-erasure-service.js"
import { makeSessionForkService } from "./session-fork-service.js"
import { makeSessionSubscriptionsService } from "./session-subscriptions-service.js"
import { makeSessionTurnsService } from "./session-turns.js"
import { makeSessionsService } from "./sessions-service.js"
import { makeSteeredPromptQueueService } from "./steered-prompt-queue-service.js"
import { makeStreamingReconciliationService } from "./streaming-reconciliation-service.js"
import { makeSyncService } from "./sync-service.js"
import { makeTerminalPaneTitlesService } from "./terminal-pane-titles.js"
import { makeThreadsService } from "./threads.js"
import { makeTranscriptService } from "./transcript-service.js"
import { makeUpdatesService } from "./updates-service.js"
import { makeWorkspaceCreationService } from "./workspace-creation-service.js"
import { makeWorkspaceGitService } from "./workspace-git.js"
import { makeWorkspaceMediaService } from "./workspace-media.js"
import { makeWorkspacesService } from "./workspaces-service.js"
import { makeWorktreesService } from "./worktrees-service.js"

export const createService = (
  sqlite: Database.Database,
  config: CodevisorDatabaseConfig
): CodevisorDatabaseService => {
  const migrate = attempt("migrate", () => runDatabaseMigrations(sqlite, config))

  const context = createServiceContext(sqlite, config)

  return {
    migrate,
    close: Effect.sync(() => sqlite.close()),
    ...makeNavigationService(context),
    ...makeProjectsService(context),
    ...makeWorktreesService(context),
    ...makeBotsService(context),
    ...makeBotMessagesService(context),
    ...makeThreadsService(context),
    ...makeFeedService(context),
    ...makeWorkspacesService(context),
    ...makeCheckoutsService(context),
    ...makeFleetBotsService(context),
    ...makeTerminalPaneTitlesService(context),
    ...makeWorkspaceGitService(context),
    ...makeWorkspaceCreationService(context),
    ...makeSessionsService(context),
    ...makeTranscriptService(context),
    ...makeSessionForkService(context),
    ...makeSavedChatService(context),
    ...makeCreatedAgentsService(context),
    ...makeDeferredArchivesService(context),
    ...makeAssistantTextsService(context),
    ...makeStreamingReconciliationService(context),
    ...makeEventsService(context),
    ...makePromptQueueService(context),
    ...makeSteeredPromptQueueService(context),
    ...makeSessionTurnsService(context),
    ...makeSessionAnnouncementsService(context),
    ...makeSessionSubscriptionsService(context),
    ...makePluginEventSubscriptionsService(context),
    ...makePluginAppContextsService(context),
    ...makePluginEventsService(context),
    ...makePluginSetupsService(context),
    ...makeAutoResumeService(context),
    ...makeAgentStartReceipts(context),
    ...makeFleetOutboxService(context),
    ...makeRunnerEventReceiptsService(context),
    ...makePendingTextCapturesService(context),
    ...makeFilesService(context),
    ...makeDatabaseSpaceService(context),
    ...makeSessionErasureService(context),
    ...makeWorkspaceMediaService(context),
    ...makeHarnessService(context),
    ...makeFreshAgentSessionsService(context),
    ...makeMcpService(context),
    ...makeAuthService(context),
    ...makeBrowserStateService(context),
    ...makeBrowserFaviconService(context),
    ...makeMachineSettingsService(context),
    ...makeUpdatesService(context),
    ...makeSyncService(context)
  }
}
