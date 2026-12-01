import type { GmailMessage, GmailThread, MessageFormat } from "@codevisor/plugin-gmail/gmail-api"

import { fetchMessages, newestFirst } from "./gmail-imap-fetch.js"
import { imapIdOf, notFoundError } from "./gmail-imap-ids.js"
import type { MessageCache } from "./gmail-imap-search.js"
import type { ImapSession } from "./gmail-imap-session.js"

export const messageById = async (
  session: ImapSession,
  cache: MessageCache,
  id: string,
  format: MessageFormat
): Promise<GmailMessage> => {
  const cached = cache.get(id)
  if (cached !== undefined && format === "metadata") return cached

  const message = await session.inMailbox("all", async (flow) => {
    const uids = await newestFirst(flow, { emailId: imapIdOf(id, "message") })
    return (await fetchMessages(flow, uids.slice(0, 1), format))[0]
  })
  if (message === undefined) throw notFoundError("message", id)

  return message
}

export const threadById = async (
  session: ImapSession,
  id: string,
  format: MessageFormat
): Promise<GmailThread> => {
  const messages = await session.inMailbox("all", async (flow) => {
    const uids = await newestFirst(flow, { threadId: imapIdOf(id, "thread") })
    return fetchMessages(flow, uids.toReversed(), format)
  })
  if (messages.length === 0) throw notFoundError("thread", id)

  return { id, messages }
}

export const sentCopy = async (
  session: ImapSession,
  messageId: string
): Promise<GmailMessage | undefined> =>
  session.inMailbox("sent", async (flow) => {
    const uids = await newestFirst(flow, { header: { "message-id": messageId } })
    return (await fetchMessages(flow, uids.slice(0, 1), "metadata"))[0]
  })
