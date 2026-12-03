import { randomUUID } from "node:crypto"

import type { LiveConnection } from "./live-api.js"

export interface VoiceLine {
  readonly hangUp: () => void
}

export const LONGEST_WAIT_FOR_CLOSE_MS = 5_000

export const openVoiceLine = (connection: LiveConnection, ended: () => void): VoiceLine => {
  let closing: NodeJS.Timeout | undefined
  let finished = false

  const finish = (): void => {
    if (finished) return

    finished = true
    clearTimeout(closing)
    connection.close()
    ended()
  }

  connection.onEvent((event) => {
    if (event["type"] === "session.closed") finish()
  })
  connection.onClose(finish)

  return {
    hangUp: () => {
      if (finished || closing !== undefined) return

      connection.send({ type: "session.close", event_id: randomUUID() })
      closing = setTimeout(finish, LONGEST_WAIT_FOR_CLOSE_MS)
    }
  }
}
