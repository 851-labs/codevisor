import { AgentRuntimeError } from "@codevisor/agent-runtime"
import { SetGoalRequest, SetModeRequest } from "@codevisor/api"
import {
  HttpFailure,
  readSchema,
  writeJson,
  type MachineSessionRoutes
} from "@codevisor/machine-routes"

import type { ChatControls } from "./chat-controls.js"

const route = /^\/v1\/sessions\/([a-f0-9-]+)\/(mode|goal|usage-limits)$/i

export const routeChatControls = async (
  req: Parameters<MachineSessionRoutes["request"]>[0],
  res: Parameters<MachineSessionRoutes["request"]>[1],
  url: URL,
  controls: ChatControls
): Promise<boolean> => {
  const match = route.exec(url.pathname)
  if (!match) return false

  const id = match[1]!
  res.setHeader("Cache-Control", "no-store")
  try {
    switch (req.method + " " + match[2]) {
      case "POST mode":
        writeJson(res, 202, await controls.setMode(id, await readSchema(req, SetModeRequest)))
        return true
      case "POST goal":
        writeJson(res, 202, await controls.setGoal(id, await readSchema(req, SetGoalRequest)))
        return true
      case "DELETE goal":
        await controls.clearGoal(id)
        writeJson(res, 204, undefined)
        return true
      case "GET usage-limits":
        writeJson(res, 200, await controls.usageLimits(id))
        return true
      default:
        return false
    }
  } catch (cause) {
    if (cause instanceof AgentRuntimeError) throw new HttpFailure(422, cause.message)
    throw cause
  }
}
