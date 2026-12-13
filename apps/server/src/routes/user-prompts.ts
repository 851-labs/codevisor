import { writeEventsTogether, writeUserPrompt, type RecordedPrompt } from "@codevisor/chat-core"

import type { CodevisorServerServices, EventFanout } from "../server-context.js"

export const recordUserPrompt = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  prompt: RecordedPrompt
): Promise<void> =>
  writeEventsTogether(services.db, fanout, (writes) =>
    writeUserPrompt(writes, serverId, sessionId, prompt)
  )
