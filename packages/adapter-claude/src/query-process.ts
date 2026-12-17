import { query, type Options, type Query } from "@anthropic-ai/claude-agent-sdk"

import type { ClaudeQuery, ClaudeQueryFn, ClaudeSession } from "./session.js"

type OpenClaudeQuery = (
  options: Options,
  launch: (spawn: NonNullable<Options["spawnClaudeCodeProcess"]>) => Query
) => { readonly query: Query; close(): Promise<void> }

const shutdown = new WeakMap<ClaudeQuery, () => Promise<void>>()

const managedQuery =
  (open: OpenClaudeQuery, withQueuedMessageCancel: (native: Query) => ClaudeQuery): ClaudeQueryFn =>
  ({ prompt, options }) => {
    const handle = open(options, (spawnClaudeCodeProcess) =>
      query({ prompt, options: { ...options, spawnClaudeCodeProcess } })
    )
    const native = withQueuedMessageCancel(handle.query)
    shutdown.set(native, () => handle.close())
    return native
  }

const stopClaudeProcess = async (session: Pick<ClaudeSession, "q" | "abort">): Promise<void> => {
  session.abort.abort()
  await shutdown.get(session.q)?.()
}

export { managedQuery, stopClaudeProcess }
export type { OpenClaudeQuery }
