import type Database from "better-sqlite3"

export const installNavigationJournal = (db: Database.Database): void => {
  const tables: Record<string, readonly string[] | undefined> = {
    projects: undefined,
    project_locations: undefined,
    workspaces: undefined,
    workspace_panes: undefined,
    checkouts: undefined,
    session_attention: [
      "attention_revision",
      "turn_active",
      "runtime_state",
      "current_mode_id",
      "pending_plan_approval",
      "errored",
      "last_turn_failure",
      "agent_calls"
    ],
    session_read_state: ["last_seen_sequence", "manually_unread"],
    sessions: [
      "title",
      "agent_session_id",
      "harness_id",
      "harness_account_id",
      "workspace_id",
      "checkout_id",
      "is_archived",
      "is_detached",
      "sidebar_state",
      "pending_question",
      "config_selections",
      "unavailable_config_selections"
    ]
  }
  for (const [table, columns] of Object.entries(tables)) {
    for (const operation of ["insert", "update", "delete"] as const) {
      const record = operation === "delete" ? "old" : "new"
      const condition = triggerCondition(operation, columns)
      db.exec(navigationTriggerSql(table, operation, condition, record))
    }
  }
  db.exec(navigationTriggerSql("session_chat_state", "update", changedSection, "new", "sessions"))
  db.exec(navigationTriggerSql("chat_items", "update", changedTiming, "new", "sessions"))
}

const changedSection = `when old.current_item_id is not new.current_item_id
  and exists (select 1 from sessions where id = new.session_id and sidebar_state = 'inProgress')`

const changedTiming = `when (old.started_at is not new.started_at
    or old.plan_proposed_at is not new.plan_proposed_at or old.plan_resumed_at is not new.plan_resumed_at)
  and exists (select 1 from session_chat_state where session_id = new.session_id and current_item_id = new.id)
  and exists (select 1 from sessions where id = new.session_id and sidebar_state = 'inProgress')`

const triggerCondition = (operation: string, columns: readonly string[] | undefined): string => {
  if (operation !== "update" || columns === undefined) return ""
  return `when ${columns.map((column) => `old.${column} is not new.${column}`).join(" or ")}`
}

const navigationTriggerSql = (
  table: string,
  operation: string,
  condition: string,
  record: string,
  source = table
): string =>
  `create trigger if not exists navigation_${table}_${operation} after ${operation} on ${table} ${condition}
        begin
          insert into events (server_id, kind, subject_id, created_at, payload)
            values (coalesce((select value from instance_meta where key = 'adopted-server-id'), 'local'),
              'navigation.changed', ${record}.${table.startsWith("session_") || source !== table ? "session_id" : "id"}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), json_object('table', '${source}'${table === "project_locations" ? `, 'projectId', ${record}.project_id` : ""}));
          insert into sync_watermarks (subject_id, floor) values ('global', max(0, last_insert_rowid() - 2048))
            on conflict(subject_id) do update set floor = max(floor, excluded.floor);
          delete from events where id <= (select floor from sync_watermarks where subject_id = 'global');
        end;`
