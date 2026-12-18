import { query, type BaseHookInput, type Options, type Query } from "@anthropic-ai/claude-agent-sdk"

import type { ClaudeQuery, ClaudeQueryFn, ClaudeSession } from "./session.js"

interface ClaudeProcess {
  close(): Promise<void>
  hasUserMessage(sessionId: string, uuid: string): Promise<boolean>
}

type OpenClaudeQuery = (
  options: Options,
  launch: (
    spawn: NonNullable<Options["spawnClaudeCodeProcess"]>,
    record: (input: BaseHookInput) => void
  ) => Query
) => ClaudeProcess & { readonly query: Query }

const managedProcesses = new WeakMap<ClaudeQuery, ClaudeProcess>()

const managedQuery =
  (open: OpenClaudeQuery, withQueuedMessageCancel: (native: Query) => ClaudeQuery): ClaudeQueryFn =>
  ({ prompt, options }) => {
    const handle = open(options, (spawnClaudeCodeProcess, record) =>
      query({
        prompt,
        options: {
          ...options,
          spawnClaudeCodeProcess,
          hooks: {
            ...options.hooks,
            UserPromptSubmit: [
              ...(options.hooks?.UserPromptSubmit ?? []),
              {
                hooks: [
                  async (event) => {
                    record(event)
                    return {}
                  }
                ]
              }
            ]
          }
        }
      })
    )
    const native = withQueuedMessageCancel(handle.query)
    managedProcesses.set(native, handle)
    return native
  }

const stopClaudeProcess = async (session: Pick<ClaudeSession, "q" | "abort">): Promise<void> => {
  session.abort.abort()
  await managedProcesses.get(session.q)?.close()
}

export { managedProcesses, managedQuery, stopClaudeProcess }
export type { OpenClaudeQuery }
