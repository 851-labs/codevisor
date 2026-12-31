export {
  AttachmentStoreError,
  makeAttachmentStore,
  migrateAttachmentBlobs,
  type AttachmentStore,
  type StoredAttachmentObject
} from "./attachment-store.js"
export { removeUnreferencedAttachments } from "./attachment-sweep.js"
export type { OpenAssistantText } from "./assistant-texts.js"
export type { PendingTextCapture } from "./pending-text-captures-service.js"

export { openDatabaseHome, type DatabaseHome } from "./database-home.js"
export { startDatabaseSaver } from "./database-saver.js"

export * from "./errors.js"

export * from "./identity.js"
export * from "./ids.js"

export {
  ARCHIVE_RETENTION_SINCE_SETTING,
  FIRST_RUN_PROJECTS_PENDING,
  FIRST_RUN_PROJECTS_SETTING
} from "./machine-settings-service.js"

export {
  botPath,
  botsRoot,
  isBotFolder,
  isManagedFolder,
  isScratchFolder,
  legacyBotsRoot,
  legacyScratchWorkspacesRoot,
  legacyWorktreeTrashRoot,
  defaultCloneBaseFolder,
  scratchWorkspacePath,
  scratchWorkspacesRoot,
  worktreeNameAt,
  worktreePath,
  worktreePathBeside,
  worktreesRoot,
  worktreeTrashRoot
} from "./paths.js"

export * from "./rows.js"

export * from "./saved-chat-service.js"
export * from "./service.js"

export {
  isAgentQuestion,
  isAutomationQuestion,
  setupQuestionPresentation
} from "@codevisor/chat-store"

export type { AutoResumeRecord, AutoResumeState } from "./auto-resume-service.js"
export type { CheckoutPlace } from "./checkouts.js"
export type { CheckoutsService } from "./checkouts-service.js"
export type { FeedQuery, FeedService } from "./feed-service.js"
export type { FleetBotRecord, FleetBotsService } from "./fleet-bots-service.js"
export type { CreatedAgentsMove } from "./created-agents-service.js"
export type {
  DeferredArchive,
  DeferredArchiveRequest,
  DeferredArchiveTarget
} from "./deferred-archives.js"
export type { FleetMessage, FleetPrompt } from "./fleet-outbox-service.js"
export type { FinishedTurn } from "./turn-finish.js"
export type { SessionAnnouncement } from "./session-announcements.js"
export type { UnusedFile } from "./unused-files.js"
export type {
  AppendedThreadMessage,
  ThreadMessagePage,
  ThreadMessageRecord,
  ThreadParty,
  ThreadsService
} from "./threads.js"

export type {
  WorkspaceFileEdit,
  WorkspaceMediaCursor,
  WorkspaceMediaRow,
  WorkspaceMessageText
} from "./workspace-media.js"
export type {
  CreateWorkspaceWithSessionRecord,
  UpsertWorkspaceRecord
} from "./workspace-service-types.js"
export type {
  DeliveredPluginAppContext,
  PluginAppContextRecord,
  PluginAppContextUpdate
} from "./plugin-app-contexts-service.js"
export type {
  NewPluginEventSubscription,
  PluginEventSubscriptionRecord
} from "./plugin-event-subscriptions-service.js"
export type { ShownPluginSetup } from "./plugin-setups-service.js"
export type {
  PendingPluginEventDelivery,
  PluginEventOccurrence,
  PluginEventStored,
  RecordedPluginEvent
} from "./plugin-events-service.js"
