import type { Migration } from "./migration-types.js"

export const migrations122: ReadonlyArray<Migration> = [
  {
    id: 122,
    name: "keep a workspace's main chat and name in the shared navigation rules",
    sql: `
      drop trigger if exists workspace_main_session_insert;
      drop trigger if exists workspace_main_session_move;
      drop trigger if exists workspace_main_session_delete;
      drop trigger if exists workspace_name_follows_main_chat;
      drop trigger if exists main_chat_follows_workspace_rename;
      drop trigger if exists workspace_name_stays_with_main_chat;
      drop trigger if exists workspace_name_main_chat_changed;
    `
  }
]
