import { sameAddress } from "@codevisor/plugin-gmail/gmail-addresses"
import type { GmailMessage } from "@codevisor/plugin-gmail/gmail-api"
import { senderOf } from "@codevisor/plugin-gmail/gmail-message"
import type { ImapFlow } from "imapflow"

import type { GmailImapAccount } from "./gmail-imap-account.js"
import { fetchMessages, newestFirst } from "./gmail-imap-fetch.js"

export interface InboxFeed {
  accountId: string
  email: string
  client: ImapFlow
  uidValidity: string
  lastUid: number
  streams: number
  work: Promise<void>
  closed: AbortController
}

export interface CaughtUp {
  truncated: boolean
  messages: ReadonlyArray<GmailMessage>
}

export const maxBacklog = 100

export const openInboxFeed = async (
  client: ImapFlow,
  account: GmailImapAccount
): Promise<InboxFeed> => {
  client.on("error", () => undefined)
  await client.connect()
  const inbox = await client.mailboxOpen("INBOX")
  const feed: InboxFeed = {
    accountId: account.id,
    email: account.email,
    client,
    uidValidity: String(inbox.uidValidity),
    lastUid: inbox.uidNext - 1,
    streams: 0,
    work: Promise.resolve(),
    closed: new AbortController()
  }
  client.on("close", () => feed.closed.abort())
  return feed
}

export const feedCursor = (feed: InboxFeed): string => `${feed.uidValidity}:${feed.lastUid}`

export const catchUp = async (
  feed: InboxFeed,
  cursor: string | null | undefined
): Promise<CaughtUp> => {
  if (cursor == null) return { truncated: false, messages: [] }

  const since = lastUidIn(cursor, feed.uidValidity)
  if (since === undefined) return { truncated: true, messages: [] }

  const uids = await uidsBetween(feed, since, feed.lastUid)
  return {
    truncated: uids.length > maxBacklog,
    messages: await incoming(feed, uids.slice(0, maxBacklog))
  }
}

export const newArrivals = async (feed: InboxFeed): Promise<ReadonlyArray<GmailMessage>> => {
  const uids = await uidsBetween(feed, feed.lastUid, Number.MAX_SAFE_INTEGER)
  if (uids.length === 0) return []

  feed.lastUid = Math.max(...uids)
  return incoming(feed, uids)
}

export const enqueue = <T>(feed: InboxFeed, task: () => Promise<T>): Promise<T> => {
  const run = feed.work.then(task)
  feed.work = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

const lastUidIn = (cursor: string, uidValidity: string): number | undefined => {
  const match = cursorPattern.exec(cursor)
  if (match === null || match[1] !== uidValidity) return undefined

  return Number(match[2])
}

const uidsBetween = async (feed: InboxFeed, after: number, through: number) =>
  (await newestFirst(feed.client, { uid: `${after + 1}:*` })).filter(
    (uid) => uid > after && uid <= through
  )

const incoming = async (
  feed: InboxFeed,
  uids: ReadonlyArray<number>
): Promise<Array<GmailMessage>> =>
  (await fetchMessages(feed.client, uids.toReversed(), "metadata", [inboxLabel])).filter(
    (message) => isIncoming(message, feed.email)
  )

const isIncoming = (message: GmailMessage, email: string): boolean =>
  !message.labelIds.includes("SENT") && !sameAddress(senderOf(message), email)

const cursorPattern = /^(\d+):(\d+)$/
const inboxLabel = "\\Inbox"
