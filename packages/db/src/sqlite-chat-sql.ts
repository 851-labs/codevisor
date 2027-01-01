export const itemColumns = `position, role, message_id, status, created_at, updated_at, turn_id,
  started_at, completed_at, stop_reason, stop_detail, stop_kind, retryable, attachments,
  has_details, revision, origin, attribution, sent_by_agent_id, sent_by_agent_machine_id,
  plan_proposed_at, plan_resumed_at`

export const chatSql = {
  ensureState: `insert into session_chat_state (session_id, next_position, current_item_id)
    values (?, 0, null) on conflict(session_id) do nothing`,
  state: "select next_position, current_item_id from session_chat_state where session_id = ?",
  setState:
    "update session_chat_state set next_position = ?, current_item_id = ? where session_id = ?",
  item: `select id, ${itemColumns} from chat_items where id = ? and session_id = ?`,
  insertItem: `insert into chat_items (id, session_id, ${itemColumns})
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(id) do nothing`,
  putItem: `update chat_items set position = ?, role = ?, message_id = ?, status = ?,
    created_at = ?, updated_at = ?, turn_id = ?, started_at = ?, completed_at = ?,
    stop_reason = ?, stop_detail = ?, stop_kind = ?, retryable = ?, attachments = ?,
    has_details = ?, revision = ?, origin = ?, attribution = ?, sent_by_agent_id = ?,
    sent_by_agent_machine_id = ?, plan_proposed_at = ?, plan_resumed_at = ?
    where id = ? and session_id = ?`,
  latestStreaming: `select id from chat_items
    where session_id = ? and role = 'assistant' and status = 'streaming'
    order by position desc limit 1`,
  recent: "select id from chat_items where session_id = ? order by position desc limit ?",
  userByMessage:
    "select id from chat_items where session_id = ? and role = 'user' and message_id = ? limit 1",
  putPart: `insert into chat_parts (id, item_id, position, kind, text, data_json, revision)
    values (?, ?, ?, ?, ?, null, 1)
    on conflict(item_id, position) do update set
      kind = excluded.kind, text = excluded.text, revision = chat_parts.revision + 1`,
  route: "select item_id from chat_item_routes where session_id = ? and route_key = ?",
  part: "select text from chat_parts where item_id = ? and kind = ? order by position limit 1",
  setRoute: `insert into chat_item_routes (session_id, route_key, item_id) values (?, ?, ?)
    on conflict(session_id, route_key) do update set item_id = excluded.item_id`,
  moveTurnRoutes: `update chat_item_routes set item_id = ?
    where session_id = ? and item_id = ? and route_key like 'turn:%'`,
  ensureAttention: `insert into session_attention (session_id, current_mode_id)
    select id, json_extract(config_selections, '$.mode') from sessions where id = ?
    on conflict do nothing`,
  queued: "select 1 from prompt_queue_items where session_id = ? limit 1",
  harness: "select harness_id from sessions where id = ?",
  migrated:
    "select 1 from backfill_jobs where id = 'persisted-transcript-state-v1' and state = 'completed'"
}

export const entryColumns =
  "item_id, entry_key, position, revision, parent_id, category, phase, text_length, payload"

export const entrySql = {
  one: `select ${entryColumns} from transcript_entries where item_id = ? and entry_key = ?`,
  insert: `insert into transcript_entries (${entryColumns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(item_id, entry_key) do nothing`,
  put: `insert into transcript_entries (${entryColumns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(item_id, entry_key) do update set position = excluded.position,
      revision = excluded.revision, parent_id = excluded.parent_id, category = excluded.category,
      phase = excluded.phase, text_length = excluded.text_length, payload = excluded.payload`,
  delete: "delete from transcript_entries where item_id = ? and entry_key = ?",
  latestText: `select entry_key from transcript_entries
    where item_id = ? and parent_id = ? and category = 'text' order by position desc limit 1`,
  inCategory: `select ${entryColumns} from transcript_entries
    where item_id = ? and category = ? order by position`,
  count: "select count(*) as count from transcript_entries where item_id = ?",
  first: `select entry_key from transcript_entries
    where item_id = ? and category = ? order by position limit 1`,
  appTools: `select ${entryColumns} from transcript_entries
    where item_id = ? and category = 'tool' and payload like '%"codevisorExecution"%"apps"%'
    order by position`,
  latestAnswer: `select entry_key from transcript_entries
    where item_id = ? and parent_id = '' and category = 'text' and text_length > 0
      and phase is not 'commentary' order by position desc limit 1`,
  latestCommentary: `select entry_key from transcript_entries
    where item_id = ? and parent_id = '' and category = 'text' and text_length > 0
      and phase = 'commentary' order by position desc limit 1`
}

export const headSql = {
  one: "select entry_key from transcript_heads where item_id = ? and parent_id = ?",
  set: `insert into transcript_heads (item_id, parent_id, entry_key, category) values (?, ?, ?, 'text')
    on conflict(item_id, parent_id) do update set entry_key = excluded.entry_key`,
  delete: "delete from transcript_heads where item_id = ? and parent_id = ?"
}

export const chunkSql = {
  last: `select position, char_offset, text from transcript_text_chunks
    where item_id = ? and entry_key = ? order by position desc limit 1`,
  put: `insert into transcript_text_chunks (item_id, entry_key, position, char_offset, text)
    values (?, ?, ?, ?, ?)
    on conflict(item_id, entry_key, position) do update set
      char_offset = excluded.char_offset, text = excluded.text`,
  delete: "delete from transcript_text_chunks where item_id = ? and entry_key = ?",
  page: `select position, char_offset, text from transcript_text_chunks
    where item_id = ? and entry_key = ? and position >= ? order by position limit ?`
}

export const bodySql = {
  fields: `select field, revision, encoding, size_bytes from transcript_body_fields
    where item_id = ? and entry_key = ? order by field`,
  deleteChunks:
    "delete from transcript_body_chunks where item_id = ? and entry_key = ? and field = ?",
  deleteField:
    "delete from transcript_body_fields where item_id = ? and entry_key = ? and field = ?",
  insertField: `insert into transcript_body_fields (item_id, entry_key, field, revision, encoding, size_bytes)
    values (?, ?, ?, ?, ?, ?)`,
  insertChunk:
    "insert into transcript_body_chunks (item_id, entry_key, field, position, text) values (?, ?, ?, ?, ?)"
}

export const sessionSql = {
  addUsage: `update sessions set
    usage_used = coalesce(?, usage_used), usage_size = coalesce(?, usage_size),
    input_tokens = coalesce(?, input_tokens),
    cached_input_tokens = coalesce(?, cached_input_tokens),
    output_tokens = coalesce(?, output_tokens),
    reasoning_output_tokens = coalesce(?, reasoning_output_tokens),
    total_tokens = coalesce(?, total_tokens),
    cost_amount = coalesce(?, cost_amount),
    cost_currency = coalesce(?, cost_currency),
    cost_kind = coalesce(?, cost_kind)
    where id = ?`,
  state: "select payload from session_state where session_id = ? and state_key = ?",
  usage: `select usage_used, usage_size, input_tokens, cached_input_tokens, output_tokens,
    reasoning_output_tokens, total_tokens, cost_amount, cost_currency, cost_kind
    from sessions where id = ?`,
  saveState: `insert into session_state (session_id, state_key, revision, payload) values (?, ?, ?, ?)
    on conflict(session_id, state_key) do update set
      revision = excluded.revision, payload = excluded.payload`,
  bumpRevision: "update sessions set revision = revision + 1 where id = ? returning revision"
}

export const receiptSql = {
  read: "select seq from runner_event_receipts where journal_id = ? and route = ?",
  record: `insert into runner_event_receipts (journal_id, route, seq) values (?, ?, ?)
    on conflict(journal_id, route) do update set seq = max(seq, excluded.seq)`
}

export const eventSql = {
  insert: `insert into session_events (
    session_id, revision, global_event_id, server_id, kind, created_at, payload, chat_item_id
  ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
  linkItem: "update session_events set chat_item_id = ? where session_id = ? and revision = ?"
}
