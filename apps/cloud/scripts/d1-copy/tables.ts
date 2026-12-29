import * as schema from "@codevisor/cloud-db/schema"
import { is } from "drizzle-orm"
import { getTableConfig, PgTable } from "drizzle-orm/pg-core"

export type Row = Readonly<Record<string, unknown>>

export type Snapshot = ReadonlyMap<string, ReadonlyArray<Row>>

export interface CopiedColumn {
  readonly name: string
  readonly type: string
}

export interface CopiedTable {
  readonly name: string
  readonly columns: ReadonlyArray<CopiedColumn>
  readonly key: ReadonlyArray<string>
}

const copyOrder = [
  "user",
  "session",
  "account",
  "verification",
  "device_code",
  "apikey",
  "plugin_reports",
  "plugin_blocks",
  "plugin_age_ratings",
  "plugin_publisher_blocks",
  "plugin_consents",
  "tunnel_endpoint",
  "machine_invite",
  "inbox",
  "inbox_route",
  "sentry_installation",
  "oauth_flow"
]

const retiredTables = new Set(["rate_limit", "d1_migrations", "sqlite_sequence"])

const postgresOnlyTables = new Set([
  "auth_rate_limit",
  "ios_release",
  "oauth_client",
  "oauth_refresh_token",
  "oauth_access_token",
  "oauth_consent",
  "jwks",
  "sandbox_consent",
  "sandbox_device",
  "sandbox_secret",
  "sandbox_record",
  "sandbox_profile",
  "sandbox_archive",
  "sandbox_archive_part",
  "runner_file",
  "sandbox_setup_log",
  "runner_workspace",
  "cloud_chat",
  "cloud_chat_prompt",
  "cloud_chat_receipt",
  "cloud_chat_event",
  "cloud_chat_item",
  "cloud_chat_part",
  "cloud_chat_route",
  "cloud_chat_entry",
  "cloud_chat_head",
  "cloud_chat_text_chunk",
  "cloud_chat_body_field",
  "cloud_chat_body_chunk",
  "cloud_chat_session_state"
])

export const copiedTables: ReadonlyArray<CopiedTable> = orderedTables()

export const isRetiredTable = (name: string): boolean =>
  retiredTables.has(name) || name.startsWith("_cf_")

export const tableNamed = (name: string): CopiedTable | undefined =>
  copiedTables.find((table) => table.name === name)

function orderedTables(): Array<CopiedTable> {
  const byName = new Map(schemaTables().map((table) => [table.name, table]))
  const unordered = [...byName.keys()].filter(
    (name) => !copyOrder.includes(name) && !postgresOnlyTables.has(name)
  )
  if (unordered.length > 0) throw new Error(`Add ${unordered.join(", ")} to the D1 copy order`)

  return copyOrder.map((name) => {
    const table = byName.get(name)
    if (table === undefined) throw new Error(`The D1 copy order names a missing table: ${name}`)
    return table
  })
}

function schemaTables(): Array<CopiedTable> {
  return Object.values(schema).flatMap((value) =>
    is(value, PgTable) ? [describeTable(value)] : []
  )
}

function describeTable(table: PgTable): CopiedTable {
  const config = getTableConfig(table)
  const compositeKey = config.primaryKeys[0]?.columns.map((column) => column.name)
  return {
    name: config.name,
    columns: config.columns.map((column) => ({ name: column.name, type: column.columnType })),
    key:
      compositeKey ?? config.columns.filter((column) => column.primary).map((column) => column.name)
  }
}
