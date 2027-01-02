import { DatabaseSync } from "node:sqlite"

const LARGEST = `select session_id as id from chat_items group by session_id
  order by count(*) desc, session_id limit 6`
const ENTRIES = `select item.session_id as chat, item.id as item, entry.entry_key as key
  from chat_items item join transcript_entries entry on entry.item_id = item.id
  where item.session_id = ? order by item.position, entry.position limit ?`
const ITEMS = "select id from chat_items where session_id = ? order by position desc limit ?"

export const knownIds = (database, many) => {
  const db = new DatabaseSync(database, { readOnly: true })
  const all = (sql, ...values) => db.prepare(sql).all(...values)
  const of = (table) => spread(all(`select id from ${table} order by id`), many).map(({ id }) => id)
  const chats = [...new Set([...all(LARGEST).map(({ id }) => id), ...of("sessions")])]
  const ids = {
    chats,
    items: chats.flatMap((chat) => all(ITEMS, chat, 4).map(({ id }) => ({ chat, item: id }))),
    entries: chats.slice(0, 40).flatMap((chat) => all(ENTRIES, chat, 12)),
    projects: of("projects"),
    workspaces: of("workspaces"),
    bots: of("bots"),
    files: of("files"),
    mcps: of("mcp_servers"),
    folders: all("select folder_path from project_locations order by id").map(
      ({ folder_path: path }) => path
    ),
    namespaces: all("select distinct namespace from sync_entries order by namespace").map(
      ({ namespace }) => namespace
    )
  }
  db.close()
  return ids
}

const spread = (rows, many) => {
  if (rows.length <= many) return rows
  return Array.from({ length: many }, (_, at) => rows[Math.floor((at * rows.length) / many)])
}
