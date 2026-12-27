import type { Project, SessionSummary } from "@codevisor/api"
import { isoTimestamp } from "@codevisor/api"
import type Database from "better-sqlite3"

import { latestBotMessageColumns } from "./bot-conversation-attention.js"
import { MissingRecord } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { projectFromRow, sessionFromRow } from "./row-mappers.js"
import { projectLocationRows, projectRows, sessionRows, type ProjectLocationRow } from "./rows.js"
import type { CodevisorDatabaseConfig } from "./service.js"

export interface ServiceContext {
  readonly sqlite: Database.Database
  readonly config: CodevisorDatabaseConfig
  readonly locationRowsFor: (projectId: string) => ReadonlyArray<ProjectLocationRow>
  readonly localLocationFor: (projectId: string) => ProjectLocationRow | undefined
  readonly sessionSummarySelect: string
  readonly getProject: (id: string) => Project
  readonly getSession: (rawId: string) => SessionSummary
}

export const archivedStamp = (
  requested: boolean | undefined,
  currentlyArchived: boolean,
  currentStamp: string | undefined
): string | null => {
  const next = requested ?? currentlyArchived
  if (!next) return null
  return currentStamp ?? isoTimestamp()
}

export const createServiceContext = (
  sqlite: Database.Database,
  config: CodevisorDatabaseConfig
): ServiceContext => {
  const locationRowsFor = (projectId: string): ReadonlyArray<ProjectLocationRow> =>
    projectLocationRows.all(sqlite.prepare(contextSql.projectLocations).all(projectId))

  const localLocationFor = (projectId: string): ProjectLocationRow | undefined =>
    projectLocationRows.maybe(
      sqlite.prepare(contextSql.localLocation).get(projectId, config.serverId)
    )

  const getProject = (id: string): Project => {
    const row = projectRows.maybe(sqlite.prepare(contextSql.project).get(id))
    if (row === undefined) {
      throw new MissingRecord("Project", id)
    }
    return projectFromRow(row, locationRowsFor(row.id))
  }

  const getSession = (rawId: string): SessionSummary => {
    const id = canonicalUuid(rawId)
    const row = sessionRows.maybe(sqlite.prepare(sessionByIdSql(sessionSummarySql)).get(id))
    if (row === undefined) {
      throw new MissingRecord("Session", id)
    }
    return sessionFromRow(row, localLocationFor(row.project_id)?.folder_path)
  }

  return {
    sqlite,
    config,
    locationRowsFor,
    localLocationFor,
    sessionSummarySelect: sessionSummarySql,
    getProject,
    getSession
  }
}

export const sessionByIdSql = (summarySelect: string): string =>
  `${summarySelect} where sessions.id = ?`

const contextSql = {
  projectLocations: "select * from project_locations where project_id = ? order by created_at asc",
  localLocation: "select * from project_locations where project_id = ? and server_id = ?",
  project: "select * from projects where id = ? collate nocase"
}

const sessionSummarySql = `
    select sessions.*,
      case when sessions.sidebar_state = 'inProgress' then (
        select coalesce(item.plan_resumed_at, item.plan_proposed_at, item.started_at)
        from session_chat_state state join chat_items item on item.id = state.current_item_id
        where state.session_id = sessions.id and item.status = 'streaming'
      ) end as working_started_at,
      (select path from checkouts where checkouts.id = sessions.checkout_id) as checkout_path,
      (
        select worktree_name from checkouts where checkouts.id = sessions.checkout_id
      ) as checkout_worktree_name,
      coalesce((
        select attention_revision from session_attention sa
        where sa.session_id = sessions.id
      ), 0) as attention_latest_sequence,
      coalesce((
        select last_seen_sequence from session_read_state rs
        where rs.session_id = sessions.id and rs.reader_id = 'owner'
      ), 0) as attention_last_seen_sequence,
      max(
        max(
          coalesce((
            select attention_revision from session_attention sa
            where sa.session_id = sessions.id
          ), 0) - coalesce((
            select last_seen_sequence from session_read_state rs
            where rs.session_id = sessions.id and rs.reader_id = 'owner'
          ), 0),
          0
        ),
        coalesce((
          select manually_unread from session_read_state rs
          where rs.session_id = sessions.id and rs.reader_id = 'owner'
        ), 0)
      ) as attention_unread_count,
      coalesce((
        select manually_unread from session_read_state rs
        where rs.session_id = sessions.id and rs.reader_id = 'owner'
      ), 0) as attention_manually_unread,
      coalesce((
        select errored from session_attention sa
        where sa.session_id = sessions.id
      ), 0) as attention_has_unread_error,
      coalesce((
        select pending_plan_approval from session_attention sa
        where sa.session_id = sessions.id
      ), 0) as pending_plan_approval,
      (
        select last_turn_failure from session_attention sa
        where sa.session_id = sessions.id
      ) as last_turn_failure,
      coalesce((
        select agent_calls <> '[]' from session_attention sa
        where sa.session_id = sessions.id
      ), 0) as talking_to_agent,${latestBotMessageColumns}
    from sessions`
