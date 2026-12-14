import type {
  NavigationSnapshot,
  BrowserCookieMutation,
  BrowserCookieSnapshot,
  BrowserNavigation,
  ArchivedWorktree,
  AttachmentKind,
  AttachmentRef,
  CreateProjectRequest,
  CreateSessionRequest,
  DataUpgradeProgress,
  EventEnvelope,
  FileMetadata,
  GitHead,
  GitPullRequest,
  Harness,
  Project,
  PromptSource,
  PromptOrigin,
  PromptQueueItem,
  QuestionPayload,
  SessionDetail,
  SessionSummary,
  TerminalActivity,
  TranscriptItemDetails,
  TranscriptBodyPage,
  TranscriptPage,
  UpdateInfo,
  UpdateProjectRequest,
  UpdateSessionRequest,
  UpdateWorkspaceRequest,
  UpdateWorkspacePaneRequest,
  UpsertWorkspacePaneRequest,
  Workspace,
  WorkspacePane,
  WorkspaceSnapshot,
  Worktree
} from "@codevisor/api"
import type { SyncEntryRecord } from "@codevisor/sync"
import Database from "better-sqlite3"
import { Effect } from "effect"

import type { OpenAssistantText } from "./assistant-texts.js"
import type { AutoResumeService } from "./auto-resume-service.js"
import type { BotsService } from "./bot-rows.js"
import type { CheckoutsService } from "./checkouts-service.js"
import { configureConnection } from "./connection-settings.js"
import { createService } from "./create-service.js"
import type { CreatedAgentsService } from "./created-agents-service.js"
import { DatabaseError, attempt } from "./errors.js"
import type { EventLogService } from "./events-service.js"
import type { FileStorageService } from "./file-storage-service.js"
import type { FleetBotsService } from "./fleet-bots-service.js"
import type { FleetOutboxService } from "./fleet-outbox-service.js"
import type { McpServerRemovalService } from "./mcp-service.js"
import type { PendingTextCapturesService } from "./pending-text-captures-service.js"
import type { PluginDatabaseService } from "./plugin-database-service.js"
import type {
  HarnessAccountRecord,
  HarnessUpdateStateRecord,
  McpServerRecord,
  NativeConfigBackupRecord,
  NativeMcpRemovalRecord,
  SaveHarnessAccountRequest,
  SaveMcpServerRecordRequest,
  SaveNativeMcpRemovalRequest,
  UpdateHarnessAccountAuthRequest
} from "./rows.js"
import type { RunnerEventReceiptsService } from "./runner-event-receipts-service.js"
import type { SavedChatService } from "./saved-chat-service.js"
import type { SessionAnnouncementsService } from "./session-announcements.js"
import type { SessionStandingService } from "./session-archive.js"
import type { SessionErasureService } from "./session-erasure-service.js"
import type { SessionForkService } from "./session-fork-service.js"
import type { SessionStateService } from "./session-state-types.js"
import type { SessionSubscriptionsService } from "./session-subscriptions-service.js"
import type { SessionTurnsService } from "./session-turns.js"
import type { SteeredPromptQueueService } from "./steered-prompt-queue-types.js"
import type { ReconcileQuietStreamingSession } from "./streaming-reconciliation-service.js"
import type { FinishedTurn } from "./turn-finish.js"
import type {
  WorkspaceFileEdit,
  WorkspaceMediaCursor,
  WorkspaceMediaRow,
  WorkspaceMessageText
} from "./workspace-media.js"
import type {
  CreateWorkspaceWithSession,
  DeleteWorkspacePane,
  UpsertWorkspaceRecord
} from "./workspace-service-types.js"

export interface CodevisorDatabaseConfig {
  readonly filename: string
  readonly serverId: string
  readonly onDataUpgradeProgress?: (progress: DataUpgradeProgress) => void
}

export interface CodevisorDatabaseService
  extends
    SessionStateService,
    SessionForkService,
    SavedChatService,
    CreatedAgentsService,
    CheckoutsService,
    FleetBotsService,
    BotsService,
    SessionSubscriptionsService,
    PluginDatabaseService,
    McpServerRemovalService,
    AutoResumeService,
    FileStorageService,
    FleetOutboxService,
    EventLogService,
    RunnerEventReceiptsService,
    PendingTextCapturesService,
    SteeredPromptQueueService,
    SessionTurnsService,
    SessionAnnouncementsService,
    SessionStandingService,
    SessionErasureService {
  readonly getNavigationSnapshot: Effect.Effect<NavigationSnapshot, DatabaseError>
  readonly migrate: Effect.Effect<ReadonlyArray<string>, DatabaseError>
  readonly close: Effect.Effect<void>
  readonly createProject: (request: CreateProjectRequest) => Effect.Effect<Project, DatabaseError>
  readonly listProjects: Effect.Effect<ReadonlyArray<Project>, DatabaseError>
  readonly setProjectLocationGitState: (
    id: string,
    isGitRepository: boolean
  ) => Effect.Effect<void, DatabaseError>
  readonly updateProject: (
    id: string,
    request: UpdateProjectRequest
  ) => Effect.Effect<Project, DatabaseError>
  readonly deleteProject: (id: string) => Effect.Effect<void, DatabaseError>
  readonly setProjectRepoUrl: (
    id: string,
    repoUrl: string | null
  ) => Effect.Effect<Project, DatabaseError>
  readonly createWorktree: (
    projectId: string,
    name: string,
    branch: string,
    id?: string
  ) => Effect.Effect<Worktree, DatabaseError>
  readonly listWorktrees: (
    projectId: string
  ) => Effect.Effect<ReadonlyArray<Worktree>, DatabaseError>
  readonly deleteWorktree: (id: string) => Effect.Effect<void, DatabaseError>
  readonly createArchivedWorktree: (
    record: ArchivedWorktree
  ) => Effect.Effect<ArchivedWorktree, DatabaseError>
  readonly listArchivedWorktrees: (
    projectId: string
  ) => Effect.Effect<ReadonlyArray<ArchivedWorktree>, DatabaseError>
  readonly deleteArchivedWorktree: (id: string) => Effect.Effect<void, DatabaseError>
  readonly listWorkspaces: Effect.Effect<ReadonlyArray<Workspace>, DatabaseError>
  readonly upsertWorkspace: (
    request: UpsertWorkspaceRecord
  ) => Effect.Effect<Workspace, DatabaseError>
  readonly updateWorkspace: (
    id: string,
    request: UpdateWorkspaceRequest
  ) => Effect.Effect<Workspace, DatabaseError>
  readonly deleteWorkspace: (id: string) => Effect.Effect<void, DatabaseError>
  readonly getWorkspaceSnapshot: Effect.Effect<WorkspaceSnapshot, DatabaseError>
  readonly listWorkspacePanes: Effect.Effect<ReadonlyArray<WorkspacePane>, DatabaseError>
  readonly upsertWorkspacePane: (
    workspaceId: string,
    request: UpsertWorkspacePaneRequest
  ) => Effect.Effect<WorkspacePane, DatabaseError>
  readonly updateWorkspacePane: (
    workspaceId: string,
    paneId: string,
    request: UpdateWorkspacePaneRequest
  ) => Effect.Effect<WorkspacePane, DatabaseError>
  readonly reorderWorkspacePanes: (
    workspaceId: string,
    paneIds: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlyArray<WorkspacePane>, DatabaseError>
  readonly deleteWorkspacePane: DeleteWorkspacePane
  readonly createWorkspaceWithSession: CreateWorkspaceWithSession
  readonly promoteWorkspacePaneToSession: (
    workspaceId: string,
    paneId: string,
    sessionId: string,
    title: string
  ) => Effect.Effect<WorkspacePane, DatabaseError>
  readonly setTerminalPaneStatus: (
    terminalKey: string,
    liveTitle: string | undefined,
    activity: TerminalActivity | undefined
  ) => Effect.Effect<ReadonlyArray<EventEnvelope>, DatabaseError>
  readonly clearTerminalPaneStatuses: Effect.Effect<ReadonlyArray<EventEnvelope>, DatabaseError>
  readonly setWorkspaceGit: (
    workspaceId: string,
    head: GitHead,
    pullRequest: GitPullRequest | null | undefined
  ) => Effect.Effect<ReadonlyArray<EventEnvelope>, DatabaseError>
  readonly setSessionWorkspace: (
    sessionId: string,
    workspaceId: string | null
  ) => Effect.Effect<void, DatabaseError>
  readonly createSession: (
    request: CreateSessionRequest
  ) => Effect.Effect<SessionSummary, DatabaseError>
  readonly listSessions: Effect.Effect<ReadonlyArray<SessionSummary>, DatabaseError>
  readonly getSessionSummary: (id: string) => Effect.Effect<SessionSummary, DatabaseError>
  readonly getSessionPendingQuestion: (
    id: string
  ) => Effect.Effect<QuestionPayload | undefined, DatabaseError>
  readonly markSessionRead: (
    id: string,
    throughSequence: number
  ) => Effect.Effect<SessionSummary, DatabaseError>
  readonly markSessionUnread: (id: string) => Effect.Effect<SessionSummary, DatabaseError>
  readonly clearSessionPlanApproval: (id: string) => Effect.Effect<SessionSummary, DatabaseError>
  readonly settleSessionAttention: (
    id: string
  ) => Effect.Effect<{ readonly settled: boolean; readonly nextDueAt?: string }, DatabaseError>
  readonly listPendingAttentionSettles: Effect.Effect<
    ReadonlyArray<{ readonly sessionId: string; readonly dueAt: string | null }>,
    DatabaseError
  >
  readonly getAttentionSettleDeadline: (
    id: string
  ) => Effect.Effect<string | undefined, DatabaseError>
  readonly getFinishedTurn: (id: string) => Effect.Effect<FinishedTurn | undefined, DatabaseError>
  readonly listFinishedTurns: Effect.Effect<ReadonlyArray<FinishedTurn>, DatabaseError>
  readonly markTurnAnnounced: (id: string, revision: number) => Effect.Effect<void, DatabaseError>
  readonly listSessionsRequiringResume: Effect.Effect<ReadonlyArray<string>, DatabaseError>
  readonly getSessionDetail: (id: string) => Effect.Effect<SessionDetail, DatabaseError>
  readonly listOpenAssistantTexts: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<OpenAssistantText>, DatabaseError>
  readonly readAssistantText: (
    itemId: string,
    entryKey: string
  ) => Effect.Effect<string, DatabaseError>
  readonly getTranscriptPage: (
    sessionId: string,
    before: number | string | undefined,
    limit: number,
    forward?: boolean
  ) => Effect.Effect<TranscriptPage, DatabaseError>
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
  readonly updateSession: (
    id: string,
    request: UpdateSessionRequest
  ) => Effect.Effect<SessionSummary, DatabaseError>
  readonly replaceSessionConfigSelections: (
    id: string,
    selections: Readonly<Record<string, string>>,
    unavailable?: Readonly<Record<string, string>>
  ) => Effect.Effect<void, DatabaseError>
  readonly updateSessionTitleFromHarness: (
    id: string,
    title: string
  ) => Effect.Effect<SessionSummary | undefined, DatabaseError>
  readonly deleteSession: (id: string) => Effect.Effect<void, DatabaseError>
  readonly appendConversationItem: (
    sessionId: string,
    role: "user" | "assistant" | "system",
    messageId: string | undefined,
    text: string,
    isGenerating: boolean,
    attachments?: ReadonlyArray<AttachmentRef>
  ) => Effect.Effect<void, DatabaseError>
  readonly createPromptQueueItem: (
    sessionId: string,
    text: string,
    attachments?: ReadonlyArray<AttachmentRef>,
    id?: string,
    clientId?: string,
    origin?: PromptOrigin,
    source?: PromptSource
  ) => Effect.Effect<PromptQueueItem, DatabaseError>
  readonly createFile: (
    name: string,
    mimeType: string,
    kind: AttachmentKind,
    data: Buffer
  ) => Effect.Effect<FileMetadata, DatabaseError>
  readonly createDiskFile: (metadata: FileMetadata) => Effect.Effect<FileMetadata, DatabaseError>
  readonly getFileMetadata: (id: string) => Effect.Effect<FileMetadata | undefined, DatabaseError>
  readonly listWorkspaceMedia: (
    workspaceId: string,
    includeVideos: boolean,
    before: WorkspaceMediaCursor | undefined,
    limit: number
  ) => Effect.Effect<ReadonlyArray<WorkspaceMediaRow>, DatabaseError>
  readonly recordMediaDuration: (
    sha256: string,
    durationMs: number | undefined
  ) => Effect.Effect<void, DatabaseError>
  readonly listWorkspaceMessageTexts: (
    workspaceId: string,
    before: WorkspaceMediaCursor | undefined,
    limit: number
  ) => Effect.Effect<ReadonlyArray<WorkspaceMessageText>, DatabaseError>
  readonly listWorkspaceFileEdits: (
    workspaceId: string,
    limit: number
  ) => Effect.Effect<ReadonlyArray<WorkspaceFileEdit>, DatabaseError>
  readonly listPromptQueue: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<PromptQueueItem>, DatabaseError>
  readonly updatePromptQueueItem: (
    sessionId: string,
    queueItemId: string,
    text: string,
    attachments?: ReadonlyArray<AttachmentRef>
  ) => Effect.Effect<PromptQueueItem, DatabaseError>
  readonly reorderPromptQueue: (
    sessionId: string,
    queueItemIds: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlyArray<PromptQueueItem>, DatabaseError>
  readonly deletePromptQueueItem: (
    sessionId: string,
    queueItemId: string
  ) => Effect.Effect<void, DatabaseError>
  readonly claimPromptQueueItem: (
    sessionId: string,
    queueItemId?: string
  ) => Effect.Effect<PromptQueueItem | undefined, DatabaseError>
  readonly completePromptQueueItem: (
    sessionId: string,
    queueItemId: string
  ) => Effect.Effect<void, DatabaseError>
  readonly releasePromptQueueItem: (
    sessionId: string,
    queueItemId: string
  ) => Effect.Effect<void, DatabaseError>
  readonly listProcessingPromptQueue: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<PromptQueueItem>, DatabaseError>
  readonly hasConversationMessage: (
    sessionId: string,
    messageId: string
  ) => Effect.Effect<boolean, DatabaseError>
  readonly hasTerminalAssistantAfterMessage: (
    sessionId: string,
    messageId: string
  ) => Effect.Effect<boolean, DatabaseError>
  readonly closeStaleAssistantChatItems: (
    sessionId: string,
    excludeItemId?: string
  ) => Effect.Effect<number, DatabaseError>
  readonly listQuietStreamingSessions: (
    quietSinceIso: string
  ) => Effect.Effect<ReadonlyArray<string>, DatabaseError>
  readonly reconcileQuietStreamingSession: ReconcileQuietStreamingSession
  readonly getSessionActionResult: (
    sessionId: string,
    clientActionId: string
  ) => Effect.Effect<unknown, DatabaseError>
  readonly saveSessionActionResult: (
    sessionId: string,
    clientActionId: string,
    actionKind: string,
    response: unknown
  ) => Effect.Effect<void, DatabaseError>
  readonly setHarnessEnabled: (
    harnessId: string,
    enabled: boolean
  ) => Effect.Effect<void, DatabaseError>
  readonly applyHarnessSettings: (
    harnesses: ReadonlyArray<Harness>
  ) => Effect.Effect<ReadonlyArray<Harness>, DatabaseError>
  readonly listMcpServers: Effect.Effect<ReadonlyArray<McpServerRecord>, DatabaseError>
  readonly getMcpServer: (id: string) => Effect.Effect<McpServerRecord | undefined, DatabaseError>
  readonly saveMcpServer: (
    request: SaveMcpServerRecordRequest
  ) => Effect.Effect<McpServerRecord, DatabaseError>
  readonly setProjectMcpEnabled: (
    projectId: string,
    mcpServerId: string,
    enabled: boolean
  ) => Effect.Effect<void, DatabaseError>
  readonly setSessionMcpEnabled: (
    sessionId: string,
    mcpServerId: string,
    enabled: boolean
  ) => Effect.Effect<void, DatabaseError>
  readonly resolveMcpServers: (
    projectId?: string,
    sessionId?: string
  ) => Effect.Effect<ReadonlyArray<McpServerRecord>, DatabaseError>
  readonly getNativeConfigBackup: (
    filePath: string
  ) => Effect.Effect<NativeConfigBackupRecord | undefined, DatabaseError>
  readonly saveNativeConfigBackup: (
    record: NativeConfigBackupRecord
  ) => Effect.Effect<void, DatabaseError>
  readonly saveNativeMcpRemoval: (
    request: SaveNativeMcpRemovalRequest
  ) => Effect.Effect<NativeMcpRemovalRecord, DatabaseError>
  readonly listNativeMcpRemovals: () => Effect.Effect<
    ReadonlyArray<NativeMcpRemovalRecord>,
    DatabaseError
  >
  readonly markNativeMcpRemovalRestored: (id: string) => Effect.Effect<void, DatabaseError>
  readonly listHarnessAccounts: (
    harnessId: string
  ) => Effect.Effect<ReadonlyArray<HarnessAccountRecord>, DatabaseError>
  readonly getHarnessAccount: (
    accountId: string
  ) => Effect.Effect<HarnessAccountRecord | undefined, DatabaseError>
  readonly saveHarnessAccount: (
    request: SaveHarnessAccountRequest
  ) => Effect.Effect<HarnessAccountRecord, DatabaseError>
  readonly updateHarnessAccountAuth: (
    accountId: string,
    request: UpdateHarnessAccountAuthRequest
  ) => Effect.Effect<HarnessAccountRecord, DatabaseError>
  readonly setActiveHarnessAccount: (
    harnessId: string,
    accountId: string
  ) => Effect.Effect<void, DatabaseError>
  readonly removeHarnessAccount: (accountId: string) => Effect.Effect<void, DatabaseError>
  readonly markAgentSessionFresh: (
    sessionId: string,
    agentSessionId: string
  ) => Effect.Effect<void, DatabaseError>
  readonly isAgentSessionFresh: (sessionId: string) => Effect.Effect<boolean, DatabaseError>
  readonly bindSessionHarnessAccount: (
    sessionId: string,
    accountId: string
  ) => Effect.Effect<SessionSummary, DatabaseError>
  readonly rebindHarnessAccountSessions: (
    fromAccountId: string,
    toAccountId: string
  ) => Effect.Effect<number, DatabaseError>
  readonly issuePairingToken: Effect.Effect<string, DatabaseError>
  readonly verifyBearerToken: (token: string) => Effect.Effect<boolean, DatabaseError>
  readonly getOrCreateInstanceId: Effect.Effect<string, DatabaseError>
  readonly getOrCreateConnectionToken: Effect.Effect<string, DatabaseError>
  readonly rotateConnectionToken: Effect.Effect<string, DatabaseError>
  readonly exchangeBrowserCookies: (
    mutations: ReadonlyArray<BrowserCookieMutation>
  ) => Effect.Effect<BrowserCookieSnapshot, DatabaseError>
  readonly getBrowserNavigation: (
    paneId: string
  ) => Effect.Effect<BrowserNavigation | undefined, DatabaseError>
  readonly setBrowserNavigation: (
    paneId: string,
    navigation: BrowserNavigation
  ) => Effect.Effect<void, DatabaseError>
  readonly getBrowserFavicon: (sha256: string) => Effect.Effect<Buffer | undefined, DatabaseError>
  readonly putBrowserFavicon: (sha256: string, data: Buffer) => Effect.Effect<void, DatabaseError>
  readonly getMachineSetting: (key: string) => Effect.Effect<string | undefined, DatabaseError>
  readonly setMachineSetting: (
    key: string,
    value: string | undefined
  ) => Effect.Effect<void, DatabaseError>
  readonly getUpdateInfo: Effect.Effect<UpdateInfo, DatabaseError>
  readonly setUpdateInfo: (update: UpdateInfo) => Effect.Effect<UpdateInfo, DatabaseError>
  readonly listHarnessUpdateStates: Effect.Effect<
    ReadonlyArray<HarnessUpdateStateRecord>,
    DatabaseError
  >
  readonly setHarnessUpdateState: (
    record: HarnessUpdateStateRecord
  ) => Effect.Effect<HarnessUpdateStateRecord, DatabaseError>
  readonly getSyncEntries: (
    namespace: string
  ) => Effect.Effect<ReadonlyArray<SyncEntryRecord>, DatabaseError>
  readonly mergeSyncEntries: (
    namespace: string,
    entries: ReadonlyArray<SyncEntryRecord>
  ) => Effect.Effect<
    {
      readonly merged: ReadonlyArray<SyncEntryRecord>
      readonly changed: ReadonlyArray<SyncEntryRecord>
    },
    DatabaseError
  >
}

export const makeDatabase = (
  config: CodevisorDatabaseConfig
): Effect.Effect<CodevisorDatabaseService, DatabaseError> =>
  Effect.gen(function* () {
    const sqlite = yield* attempt("open", () => new Database(config.filename))
    configureConnection(sqlite)
    const service = createService(sqlite, config)
    yield* service.migrate
    return service
  })
