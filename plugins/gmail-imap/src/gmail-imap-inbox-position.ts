import { sameAddress } from "@codevisor/plugin-gmail/gmail-addresses"
import type { GmailMessage } from "@codevisor/plugin-gmail/gmail-api"
import { receivedOccurrence } from "@codevisor/plugin-gmail/gmail-history"
import { senderOf } from "@codevisor/plugin-gmail/gmail-message"
import type { EventOccurrence } from "@codevisor/plugin-kit"

export interface InboxPosition {
  uidValidity: string
  uid: number
  newestId: bigint
}

export interface InboxArrival {
  uid: number
  message: GmailMessage
}

export interface Replay {
  position: InboxPosition
  occurrences: Array<EventOccurrence>
}

export const positionCursor = (position: InboxPosition): string =>
  `${position.uidValidity}:${position.uid}:${position.newestId.toString(16)}`

export const positionIn = (cursor: string, uidValidity: string): InboxPosition | undefined => {
  const match = cursorPattern.exec(cursor)
  if (match === null || match[1] !== uidValidity) return undefined

  return { uidValidity, uid: Number(match[2]), newestId: BigInt(`0x${match[3]}`) }
}

export const replayArrivals = (
  arrivals: ReadonlyArray<InboxArrival>,
  from: InboxPosition,
  email: string
): Replay => {
  const position = { ...from }
  const occurrences: Array<EventOccurrence> = []
  for (const { uid, message } of arrivals) {
    const id = BigInt(`0x${message.id}`)
    const isNew = id > position.newestId
    position.uid = uid
    if (isNew) position.newestId = id
    if (isNew && isIncoming(message, email))
      occurrences.push(receivedOccurrence(message, positionCursor(position)))
  }
  return { position, occurrences }
}

const isIncoming = (message: GmailMessage, email: string): boolean =>
  !message.labelIds.includes("SENT") && !sameAddress(senderOf(message), email)

const cursorPattern = /^(\d+):(\d+):([0-9a-f]{1,16})$/
