import { CHOSEN_MODE, modeForStartedAgent, modesIn } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"

import { run } from "../server-http.js"
import { isRecord } from "../unknown-values.js"

export const AGENT_START = "codevisor.agents.start"

export const inStartersMode = async (
  db: CodevisorDatabaseService,
  tool: string,
  args: unknown,
  starterId: string | undefined
): Promise<unknown> => {
  if (tool !== AGENT_START || starterId === undefined || !isRecord(args)) return args

  const starter = await run(db.getSessionSummary(starterId)).catch(() => undefined)
  if (starter === undefined) return args

  const modes = modesIn(await run(db.getSessionRuntimeState(starterId)))
  const sameHarness = args.harness === starter.harnessId
  const mode = modeForStartedAgent(starter.configSelections, modes, sameHarness)
  if (mode === undefined) return args
  return {
    ...args,
    callerDefaults: { harness: starter.harnessId, configSelections: { [CHOSEN_MODE]: mode } }
  }
}
