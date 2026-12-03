import type { Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import { integer, rowReader, text } from "./row-reader.js"
import type { ServiceContext } from "./service-context.js"

export interface RunnerEventReceiptsService {
  readonly readRunnerEventReceipts: (
    journalId: string
  ) => Effect.Effect<ReadonlyMap<string, number>, DatabaseError>
  readonly recordRunnerEventReceipt: (
    journalId: string,
    route: string,
    seq: number
  ) => Effect.Effect<void, DatabaseError>
}

export const makeRunnerEventReceiptsService = (
  context: ServiceContext
): RunnerEventReceiptsService => {
  const { sqlite } = context

  return {
    readRunnerEventReceipts: (journalId) =>
      attempt("readRunnerEventReceipts", () => {
        const rows = receiptRows.all(sqlite.prepare(receiptSql.read).all(journalId))
        return new Map(rows.map((row) => [row.route, row.seq]))
      }),
    recordRunnerEventReceipt: (journalId, route, seq) =>
      attempt("recordRunnerEventReceipt", () => {
        sqlite.prepare(receiptSql.record).run(journalId, route, seq)
      })
  }
}

const receiptRows = rowReader({ route: text, seq: integer })

const receiptSql = {
  read: "select route, seq from runner_event_receipts where journal_id = ?",
  record: `insert into runner_event_receipts (journal_id, route, seq) values (?, ?, ?)
           on conflict (journal_id, route) do update set seq = max(seq, excluded.seq)`
}
