import { AGENT_START, inStartersMode, modesIn } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"

import { run } from "../server-http.js"

export const inModeOfChat = async (
  db: CodevisorDatabaseService,
  tool: string,
  args: unknown,
  starterId: string | undefined
): Promise<unknown> => {
  if (tool !== AGENT_START || starterId === undefined) return args

  const starter = await run(db.getSessionSummary(starterId)).catch(() => undefined)
  if (starter === undefined) return args

  return inStartersMode(
    tool,
    args,
    starter,
    modesIn(await run(db.getSessionRuntimeState(starterId)))
  )
}
