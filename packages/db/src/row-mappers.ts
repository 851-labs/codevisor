import { PluginCapabilities, repoIdentityKey } from "@codevisor/api"
import type {
  ArchivedWorktree,
  FileMetadata,
  Project,
  ProjectLocation,
  SessionSummary,
  UpdateInfo,
  Worktree
} from "@codevisor/api"
import { sessionConfigSelectionsFromRaw } from "@codevisor/chat-store"
import { StringArray, parseJsonColumn } from "@codevisor/chat-store"
import { parseLabels } from "@codevisor/navigation-store"
import { Schema } from "effect"

import { agentReferencesFromRow } from "./agent-references.js"
import { botMessagePreview } from "./bot-conversation-attention.js"
import { isBotFolder, isScratchFolder, resolveSessionCwd, worktreePath } from "./paths.js"
import type {
  ArchivedWorktreeRow,
  FileMetadataRow,
  FileStorageRow,
  FileStorageRecord,
  HarnessAccountRecord,
  HarnessAccountRow,
  HarnessUpdateStateRecord,
  HarnessUpdateStateRow,
  McpServerRecord,
  McpServerRow,
  NativeMcpRemovalRecord,
  NativeMcpRemovalRow,
  ProjectLocationRow,
  ProjectRow,
  SessionRow,
  UpdateRow,
  WorktreeRow
} from "./rows.js"

export {
  serializeAttachments,
  parseAttachments,
  transcriptFromChatRow,
  promptQueueFromRow,
  listPromptQueueSync,
  eventFromRow,
  sessionEventFromRow
} from "./message-row-codecs.js"

const projectLocationFromRow = (row: ProjectLocationRow): ProjectLocation => ({
  id: row.id,
  projectId: row.project_id,
  serverId: row.server_id,
  folderPath: row.folder_path,
  ...(row.is_git_repository == null ? {} : { isGitRepository: row.is_git_repository === 1 }),
  createdAt: row.created_at
})

export const projectFromRow = (
  row: ProjectRow,
  locations: ReadonlyArray<ProjectLocationRow>
): Project => ({
  id: row.id,
  name: row.name,
  origin: row.origin,
  createdAt: row.created_at,
  locations: locations.map(projectLocationFromRow),
  ...(locations.some((location) => isScratchFolder(location.folder_path))
    ? { isScratch: true }
    : {}),
  ...(locations.some((location) => isBotFolder(location.folder_path)) ? { isBot: true } : {}),
  ...(row.repo_url === null ? {} : { repoKey: repoIdentityKey(row.repo_url) }),
  ...(row.repo_url === null ? {} : { repoUrl: row.repo_url }),
  ...(row.worktree_base_remote === null || row.worktree_base_branch === null
    ? {}
    : {
        worktreeBase: {
          remote: row.worktree_base_remote,
          branch: row.worktree_base_branch
        }
      }),
  ...(row.default_run_location === "projectDirectory" || row.default_run_location === "newWorktree"
    ? { defaultRunLocation: row.default_run_location }
    : {})
})

export const archivedWorktreeFromRow = (row: ArchivedWorktreeRow): ArchivedWorktree => ({
  id: row.id,
  projectId: row.project_id,
  serverId: row.server_id,
  originalName: row.original_name,
  branch: row.branch,
  parentSha: row.parent_sha,
  snapshotRef: row.snapshot_ref,
  createdAt: row.created_at,
  state: row.state
})

export const worktreeFromRow = (row: WorktreeRow): Worktree => ({
  id: row.id,
  projectId: row.project_id,
  serverId: row.server_id,
  name: row.name,
  branch: row.branch,
  path: worktreePath(row.project_id, row.name),
  createdAt: row.created_at
})

const actionRequiredKind = (row: SessionRow) => {
  if (row.pending_question !== null) {
    return {
      actionRequiredKind: asksForApproval(row.pending_question)
        ? ("approval" as const)
        : ("question" as const)
    }
  }
  if (row.pending_plan_approval === 1) return { actionRequiredKind: "planApproval" as const }
  return {}
}

const PendingQuestionSpecs = Schema.Struct({
  questions: Schema.Array(Schema.Struct({ isApproval: Schema.optional(Schema.Boolean) }))
})

const isPendingQuestionSpecs = Schema.is(PendingQuestionSpecs)

const asksForApproval = (pendingQuestion: string): boolean => {
  const parsed: unknown = JSON.parse(pendingQuestion)
  if (!isPendingQuestionSpecs(parsed)) return false
  return parsed.questions.length > 0 && parsed.questions.every((spec) => spec.isApproval === true)
}

interface SessionPlace {
  readonly cwd: string | undefined
  readonly worktreeName: string | undefined
}

const sessionPlace = (row: SessionRow, folderPath: string | undefined): SessionPlace => {
  if (row.checkout_path != null && row.checkout_worktree_name != null) {
    return { cwd: row.checkout_path, worktreeName: row.checkout_worktree_name }
  }
  return { cwd: resolveSessionCwd(folderPath, row.project_id, undefined), worktreeName: undefined }
}

export const sessionFromRow = (row: SessionRow, folderPath: string | undefined): SessionSummary => {
  const { cwd, worktreeName } = sessionPlace(row, folderPath)
  const configSelections = sessionConfigSelectionsFromRaw(row.config_selections)
  const unavailableConfigSelections = sessionConfigSelectionsFromRaw(
    row.unavailable_config_selections
  )
  const labels = parseLabels(row.labels)
  const latestBotMessage = botMessagePreview(
    row.latest_bot_message_text,
    row.latest_bot_message_attachments
  )
  return {
    id: row.id,
    projectId: row.project_id,
    serverId: row.server_id,
    harnessId: row.harness_id,
    ...(row.harness_account_id === null ? {} : { harnessAccountId: row.harness_account_id }),
    ...(row.agent_session_id === null ? {} : { agentSessionId: row.agent_session_id }),
    title: row.title,
    origin: row.origin,
    ...(worktreeName === undefined ? {} : { worktreeName }),
    ...(row.workspace_id === null ? {} : { workspaceId: row.workspace_id }),
    ...(cwd === undefined ? {} : { cwd }),
    ...(row.checkout_id == null ? {} : { checkoutId: row.checkout_id }),
    ...(row.is_archived === 1 ? { isArchived: true } : {}),
    ...(row.archived_at == null ? {} : { archivedAt: row.archived_at }),
    ...(row.is_detached === 1 ? { isDetached: true } : {}),
    ...(Object.keys(configSelections).length === 0 ? {} : { configSelections }),
    ...(Object.keys(unavailableConfigSelections).length === 0
      ? {}
      : { unavailableConfigSelections }),
    createdAt: row.created_at,
    ...(row.updated_at === null ? {} : { updatedAt: row.updated_at }),
    sidebarState: row.sidebar_state,
    sidebarStateChangedAt: row.sidebar_state_changed_at,
    latestAttentionSequence: row.attention_latest_sequence,
    lastSeenAttentionSequence: row.attention_last_seen_sequence,
    unreadCount: row.attention_unread_count,
    hasUnreadError: row.attention_has_unread_error === 1,
    actionRequired: row.pending_question !== null || row.pending_plan_approval === 1,
    ...actionRequiredKind(row),
    pendingPlanApproval: row.pending_plan_approval === 1,
    ...(row.last_turn_failure === null ? {} : { lastTurnFailure: row.last_turn_failure }),
    ...(row.talking_to_agent === 1 ? { talkingToAgent: true } : {}),
    ...(latestBotMessage === undefined ? {} : { latestBotMessage }),
    ...(row.created_by == null ? {} : { createdBy: row.created_by }),
    ...agentReferencesFromRow(row),
    ...(labels === undefined ? {} : { labels }),
    usage: {
      ...(row.usage_used === null ? {} : { used: row.usage_used }),
      ...(row.usage_size === null ? {} : { size: row.usage_size }),
      ...(row.input_tokens === null ? {} : { inputTokens: row.input_tokens }),
      ...(row.cached_input_tokens === null ? {} : { cachedInputTokens: row.cached_input_tokens }),
      ...(row.output_tokens === null ? {} : { outputTokens: row.output_tokens }),
      ...(row.reasoning_output_tokens === null
        ? {}
        : { reasoningOutputTokens: row.reasoning_output_tokens }),
      ...(row.total_tokens === null ? {} : { totalTokens: row.total_tokens }),
      ...(row.cost_amount === null ? {} : { costAmount: row.cost_amount }),
      ...(row.cost_currency === null ? {} : { costCurrency: row.cost_currency }),
      ...(row.cost_kind === null ? {} : { costKind: row.cost_kind })
    }
  }
}

export const harnessAccountFromRow = (row: HarnessAccountRow): HarnessAccountRecord => ({
  id: row.id,
  harnessId: row.harness_id,
  profileKind: row.profile_kind,
  ...(row.profile_key === null ? {} : { profileKey: row.profile_key }),
  label: row.label,
  ...(row.email === null ? {} : { email: row.email }),
  ...(row.organization_id === null ? {} : { organizationId: row.organization_id }),
  ...(row.auth_method === null ? {} : { authMethod: row.auth_method }),
  authState: row.auth_state,
  isActive: row.is_active === 1,
  canLogin: row.can_login === 1,
  canLogout: row.can_logout === 1,
  ...(row.last_checked_at === null ? {} : { lastCheckedAt: row.last_checked_at }),
  ...(row.detail === null ? {} : { detail: row.detail }),
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

export const fileMetadataFromRow = (row: FileMetadataRow): FileMetadata => ({
  id: row.id,
  name: row.name,
  mimeType: row.mime_type,
  sizeBytes: row.size_bytes,
  sha256: row.sha256,
  kind: row.kind,
  createdAt: row.created_at
})

export const fileStorageRecordFromRow = (row: FileStorageRow): FileStorageRecord => ({
  metadata: fileMetadataFromRow(row),
  storageState: row.storage_state,
  data: row.data
})

export const harnessUpdateStateFromRow = (
  row: HarnessUpdateStateRow
): HarnessUpdateStateRecord => ({
  harnessId: row.harness_id,
  info: {
    updateAvailable: row.update_available === 1,
    ...(row.installed_version === null ? {} : { installedVersion: row.installed_version }),
    ...(row.latest_version === null ? {} : { latestVersion: row.latest_version }),
    ...(row.source === null ? {} : { source: row.source }),
    ...(row.install_origin === null ? {} : { installOrigin: row.install_origin }),
    ...(row.channel === null ? {} : { channel: row.channel }),
    ...(row.checked_at === null ? {} : { checkedAt: row.checked_at })
  }
})

export const updateFromRow = (row: UpdateRow): UpdateInfo => ({
  currentVersion: row.current_version,
  latestVersion: row.latest_version,
  updateAvailable: row.update_available === 1,
  channel: row.channel,
  ...(row.checked_at === null ? {} : { checkedAt: row.checked_at }),
  migrationState: row.migration_state
})

export const mcpServerFromRow = (row: McpServerRow): McpServerRecord => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  canEdit: row.kind === "managed",
  canRemove: row.kind === "managed",
  transport: row.transport,
  ...(row.url === null ? {} : { url: row.url }),
  ...(row.command === null ? {} : { command: row.command }),
  args: parseJsonColumn(StringArray, row.args),
  enabled: row.enabled === 1,
  authType: row.auth_type,
  ...(row.oauth_scope === null ? {} : { oauthScope: row.oauth_scope }),
  connectionState: row.connection_state,
  toolCount: row.tool_count,
  ...(row.detail === null ? {} : { detail: row.detail }),
  ...(row.secret_cipher === null ? {} : { secretCipher: row.secret_cipher }),
  ...(row.catalog_id === null ? {} : { catalogId: row.catalog_id }),
  ...(row.catalog_version === null ? {} : { catalogVersion: row.catalog_version }),
  ...pluginCapabilitiesColumn(row.capabilities),
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

const pluginCapabilitiesColumn = (
  raw: string | null
): { readonly capabilities?: PluginCapabilities } => {
  if (raw === null) return {}
  try {
    return { capabilities: parseJsonColumn(PluginCapabilities, raw) }
  } catch {
    return {}
  }
}

export const nativeMcpRemovalFromRow = (row: NativeMcpRemovalRow): NativeMcpRemovalRecord => ({
  configPath: row.config_path,
  fragment: row.fragment,
  harnessId: row.harness_id,
  id: row.id,
  removedAt: row.removed_at,
  serverName: row.server_name
})

export {
  checkoutFromRow,
  parseLabels,
  serializeLabels,
  workspaceFromRow,
  workspacePaneFromRow
} from "@codevisor/navigation-store"
