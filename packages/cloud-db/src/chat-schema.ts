import { sql } from "drizzle-orm"
import { bigint, boolean, index, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core"

import { user } from "./schema.js"

const epochMilliseconds = (name: string) => bigint(name, { mode: "number" })

const chatId = () =>
  text("chat_id")
    .notNull()
    .references(() => cloudChat.chatId, { onDelete: "cascade" })

export const cloudChat = pgTable(
  "cloud_chat",
  {
    chatId: text("chat_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    workspaceId: text("workspace_id"),
    revision: integer("revision").notNull().default(0),
    backupVersion: epochMilliseconds("backup_version").notNull().default(1),
    savedVersion: epochMilliseconds("saved_version").notNull().default(0),
    backupKey: text("backup_key"),
    backupRetryAt: epochMilliseconds("backup_retry_at").notNull().default(0),
    nextPosition: integer("next_position").notNull().default(0),
    currentItemId: text("current_item_id"),
    turnLive: boolean("turn_live").notNull().default(false),
    harnessId: text("harness_id"),
    attention: text("attention"),
    attentionSettleAt: text("attention_settle_at"),
    lastSeenRevision: integer("last_seen_revision").notNull().default(0),
    livePromptId: text("live_prompt_id"),
    sealedValues: text("sealed_values"),
    updatedAt: epochMilliseconds("updated_at").notNull()
  },
  (table) => [
    index("cloud_chat_backups")
      .on(table.backupRetryAt, table.updatedAt)
      .where(sql`${table.backupVersion} > ${table.savedVersion}`),
    index("cloud_chat_workspace").on(table.userId, table.workspaceId),
    index("cloud_chat_user").on(table.userId),
    index("cloud_chat_attention_settle").on(table.attentionSettleAt)
  ]
)

export const cloudChatPrompt = pgTable(
  "cloud_chat_prompt",
  {
    chatId: chatId(),
    promptId: text("prompt_id").notNull(),
    position: bigint("position", { mode: "number" }).notNull(),
    state: text("state").notNull(),
    createdAt: text("created_at").notNull(),
    sealed: text("sealed").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.promptId] }),
    index("cloud_chat_prompt_next").on(table.chatId, table.state, table.position)
  ]
)

export const cloudChatReceipt = pgTable(
  "cloud_chat_receipt",
  {
    chatId: chatId(),
    journalId: text("journal_id").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull()
  },
  (table) => [primaryKey({ columns: [table.chatId, table.journalId] })]
)

export const cloudChatEvent = pgTable(
  "cloud_chat_event",
  {
    chatId: chatId(),
    revision: integer("revision").notNull(),
    kind: text("kind").notNull(),
    createdAt: text("created_at").notNull(),
    chatItemId: text("chat_item_id"),
    sealed: text("sealed").notNull()
  },
  (table) => [primaryKey({ columns: [table.chatId, table.revision] })]
)

export const cloudChatItem = pgTable(
  "cloud_chat_item",
  {
    chatId: chatId(),
    itemId: text("item_id").notNull(),
    position: integer("position").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull(),
    messageId: text("message_id"),
    revision: integer("revision").notNull(),
    updatedAt: text("updated_at").notNull(),
    sealed: text("sealed").notNull(),
    renderable: boolean("renderable").notNull().default(false),
    rendered: text("rendered")
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.itemId] }),
    index("cloud_chat_item_rendered").on(table.chatId, table.renderable, table.position),
    index("cloud_chat_item_position").on(table.chatId, table.position),
    index("cloud_chat_item_streaming").on(table.chatId, table.role, table.status, table.position),
    index("cloud_chat_item_message").on(table.chatId, table.role, table.messageId)
  ]
)

export const cloudChatPart = pgTable(
  "cloud_chat_part",
  {
    chatId: chatId(),
    itemId: text("item_id").notNull(),
    kind: text("kind").notNull(),
    revision: integer("revision").notNull(),
    sealed: text("sealed").notNull()
  },
  (table) => [primaryKey({ columns: [table.chatId, table.itemId, table.kind] })]
)

export const cloudChatRoute = pgTable(
  "cloud_chat_route",
  {
    chatId: chatId(),
    routeKey: text("route_key").notNull(),
    itemId: text("item_id").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.routeKey] }),
    index("cloud_chat_route_item").on(table.chatId, table.itemId)
  ]
)

export const cloudChatEntry = pgTable(
  "cloud_chat_entry",
  {
    chatId: chatId(),
    itemId: text("item_id").notNull(),
    entryKey: text("entry_key").notNull(),
    position: integer("position").notNull(),
    revision: integer("revision").notNull(),
    parentId: text("parent_id").notNull(),
    category: text("category").notNull(),
    phase: text("phase"),
    textLength: integer("text_length").notNull(),
    appFreeRevision: integer("app_free_revision"),
    sealed: text("sealed").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.chatId, table.itemId, table.entryKey] }),
    index("cloud_chat_entry_text").on(
      table.chatId,
      table.itemId,
      table.parentId,
      table.category,
      table.position
    )
  ]
)

export const cloudChatHead = pgTable(
  "cloud_chat_head",
  {
    chatId: chatId(),
    itemId: text("item_id").notNull(),
    parentId: text("parent_id").notNull(),
    entryKey: text("entry_key").notNull()
  },
  (table) => [primaryKey({ columns: [table.chatId, table.itemId, table.parentId] })]
)

export const cloudChatTextChunk = pgTable(
  "cloud_chat_text_chunk",
  {
    chatId: chatId(),
    itemId: text("item_id").notNull(),
    entryKey: text("entry_key").notNull(),
    position: integer("position").notNull(),
    charOffset: integer("char_offset").notNull(),
    sealed: text("sealed").notNull()
  },
  (table) => [primaryKey({ columns: [table.chatId, table.itemId, table.entryKey, table.position] })]
)

export const cloudChatBodyField = pgTable(
  "cloud_chat_body_field",
  {
    chatId: chatId(),
    itemId: text("item_id").notNull(),
    entryKey: text("entry_key").notNull(),
    field: text("field").notNull(),
    revision: integer("revision").notNull(),
    encoding: text("encoding").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    chunkCount: integer("chunk_count").notNull()
  },
  (table) => [primaryKey({ columns: [table.chatId, table.itemId, table.entryKey, table.field] })]
)

export const cloudChatBodyChunk = pgTable(
  "cloud_chat_body_chunk",
  {
    chatId: chatId(),
    itemId: text("item_id").notNull(),
    entryKey: text("entry_key").notNull(),
    field: text("field").notNull(),
    position: integer("position").notNull(),
    sealed: text("sealed").notNull()
  },
  (table) => [
    primaryKey({
      columns: [table.chatId, table.itemId, table.entryKey, table.field, table.position]
    })
  ]
)

export const cloudChatSessionState = pgTable(
  "cloud_chat_session_state",
  {
    chatId: chatId(),
    stateKey: text("state_key").notNull(),
    revision: integer("revision").notNull(),
    sealed: text("sealed").notNull()
  },
  (table) => [primaryKey({ columns: [table.chatId, table.stateKey] })]
)
