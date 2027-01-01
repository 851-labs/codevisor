import { dirname, join } from "node:path"

import Database from "better-sqlite3"

import type { CodevisorServerServices } from "./server.js"

interface FailingSave {
  readonly table: string
  readonly message: string
  readonly when?: string
}

export const failSaving = (
  { attachments }: CodevisorServerServices,
  { table, message, when }: FailingSave
): void => {
  const sqlite = new Database(join(dirname(attachments.root), "codevisor.sqlite"))
  const condition = when === undefined ? "" : `when ${when}`
  try {
    sqlite.exec(
      `create trigger failing_save before insert on ${table} ${condition}
       begin select raise(abort, '${message}'); end`
    )
  } finally {
    sqlite.close()
  }
}
