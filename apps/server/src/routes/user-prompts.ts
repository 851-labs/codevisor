import { writeUserPrompt, type RecordedPrompt } from "@codevisor/chat-core"

import type { CodevisorServerServices, EventFanout } from "../server-context.js"
import { macChatStore } from "./mac-chat-store.js"

export const recordUserPrompt = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  prompt: RecordedPrompt
): Promise<void> =>
  macChatStore(services.db, fanout, sessionId).together((writes) =>
    writeUserPrompt(writes, serverId, prompt)
  )
