import type { Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import { rowReader, text } from "./row-reader.js"
import type { ServiceContext } from "./service-context.js"

interface StartKey {
  readonly machine: string
  readonly caller: string
  readonly action: string
}

export interface AgentStartReceipts {
  readonly agentStartResult: (key: StartKey) => Effect.Effect<string | undefined, DatabaseError>
  readonly rememberAgentStart: (
    key: StartKey,
    response: string
  ) => Effect.Effect<void, DatabaseError>
}

export const makeAgentStartReceipts = ({ sqlite }: ServiceContext): AgentStartReceipts => ({
  agentStartResult: ({ machine, caller, action }) =>
    attempt(
      "agentStartResult",
      () => receipts.maybe(sqlite.prepare(readSql).get(machine, caller, action))?.response
    ),
  rememberAgentStart: ({ machine, caller, action }, response) =>
    attempt("rememberAgentStart", () => {
      sqlite.prepare(saveSql).run(machine, caller, action, response)
    })
})

const receipts = rowReader({ response: text })
const readSql =
  "select response from agent_start_receipts where machine = ? and caller = ? and action = ?"
const saveSql =
  "insert into agent_start_receipts(machine, caller, action, response) values (?, ?, ?, ?)"
