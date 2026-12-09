import type { EventOccurrence } from "@codevisor/plugin-kit"

import { parseAddresses } from "./gmail-addresses.js"
import type { GmailMessage } from "./gmail-api.js"
import { attachmentView, filesOf } from "./gmail-attachments.js"
import { decodeEntities } from "./gmail-body.js"
import { messageReceivedEvent } from "./gmail-event-catalog.js"
import { headerOf, receivedAt, senderOf } from "./gmail-message.js"

export const receivedOccurrence = (message: GmailMessage, cursor: string): EventOccurrence => ({
  eventId: message.id,
  name: messageReceivedEvent,
  timestamp: receivedAt(message),
  data: receivedPayload(message),
  cursor
})

const receivedPayload = (message: GmailMessage): Record<string, unknown> => ({
  messageId: message.id,
  threadId: message.threadId,
  from: senderOf(message),
  to: emailsIn(headerOf(message, "To")),
  cc: emailsIn(headerOf(message, "Cc")),
  subject: headerOf(message, "Subject"),
  snippet: decodeEntities(message.snippet),
  labels: message.labelIds,
  attachments: filesOf(message).map(attachmentView),
  receivedAt: receivedAt(message)
})

const emailsIn = (value: string): Array<string> =>
  parseAddresses(value).map((address) => address.email)
