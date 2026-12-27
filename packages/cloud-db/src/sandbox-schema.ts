import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex
} from "drizzle-orm/pg-core"

import { user } from "./schema.js"

const epochMilliseconds = (name: string) => bigint(name, { mode: "number" })
const owner = () =>
  text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" })

export const sandboxConsent = pgTable("sandbox_consent", {
  userId: owner().primaryKey(),
  statementVersion: integer("statement_version").notNull(),
  agreedAt: epochMilliseconds("agreed_at").notNull()
})

export const sandboxSecret = pgTable(
  "sandbox_secret",
  {
    userId: owner(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    keyVersion: integer("key_version").notNull(),
    sealed: text("sealed").notNull(),
    updatedAt: epochMilliseconds("updated_at").notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.kind, table.name] })]
)

export const sandboxRecord = pgTable(
  "sandbox_record",
  {
    userId: owner(),
    id: text("id").notNull(),
    record: text("record").notNull(),
    updatedAt: epochMilliseconds("updated_at").notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
)

export const sandboxProfile = pgTable(
  "sandbox_profile",
  {
    userId: owner(),
    id: text("id").notNull(),
    profile: text("profile").notNull(),
    updatedAt: epochMilliseconds("updated_at").notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
)

export const sandboxArchive = pgTable(
  "sandbox_archive",
  {
    userId: owner(),
    sandboxId: text("sandbox_id").notNull(),
    sealed: text("sealed").notNull(),
    partCount: integer("part_count"),
    receivedBy: text("received_by").array().notNull().default([]),
    bytes: integer("bytes").notNull(),
    createdAt: epochMilliseconds("created_at").notNull(),
    claimedBy: text("claimed_by"),
    claimedAt: epochMilliseconds("claimed_at")
  },
  (table) => [primaryKey({ columns: [table.userId, table.sandboxId] })]
)

export const sandboxArchivePart = pgTable(
  "sandbox_archive_part",
  {
    key: text("key").primaryKey(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    sandboxId: text("sandbox_id"),
    chatId: text("chat_id"),
    digest: text("digest").notNull(),
    ready: boolean("ready").notNull().default(false),
    createdAt: epochMilliseconds("created_at").notNull(),
    archiveAt: epochMilliseconds("archive_at")
  },
  (table) => [
    uniqueIndex("sandbox_archive_part_owner").on(table.userId, table.sandboxId, table.digest),
    uniqueIndex("sandbox_archive_part_chat").on(table.userId, table.chatId, table.digest),
    index("sandbox_archive_part_created").on(table.createdAt)
  ]
)

export const sandboxDevice = pgTable(
  "sandbox_device",
  {
    userId: owner(),
    deviceId: text("device_id").notNull(),
    publicKey: text("public_key").notNull(),
    name: text("name"),
    updatedAt: epochMilliseconds("updated_at").notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.deviceId] })]
)

export const sandboxSetupLog = pgTable(
  "sandbox_setup_log",
  {
    userId: owner(),
    sandboxId: text("sandbox_id").notNull(),
    seq: integer("seq").notNull(),
    at: epochMilliseconds("at").notNull(),
    line: text("line").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.sandboxId, table.seq] }),
    index("sandbox_setup_log_at").on(table.at)
  ]
)

export const runnerWorkspace = pgTable(
  "runner_workspace",
  {
    userId: owner(),
    id: text("id").notNull(),
    sandboxId: text("sandbox_id").notNull(),
    keyVersion: integer("key_version").notNull(),
    sealed: text("sealed").notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    uniqueIndex("runner_workspace_placement").on(table.userId, table.sandboxId)
  ]
)

export const runnerFile = pgTable(
  "runner_file",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    projectId: text("project_id").notNull(),
    sealed: text("sealed").notNull(),
    parts: text("parts").array().notNull().default([]),
    expected: integer("expected").notNull(),
    received: integer("received").notNull().default(0),
    createdAt: epochMilliseconds("created_at").notNull()
  },
  (table) => [index("runner_file_owner").on(table.userId, table.projectId)]
)
