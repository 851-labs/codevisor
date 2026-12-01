import type { EventOccurrence } from "@codevisor/plugin-kit"
import type { ImapFlow } from "imapflow"

import type { GmailImapAccount } from "./gmail-imap-account.js"
import { fetchArrivals, newestFirst } from "./gmail-imap-fetch.js"
import {
  type InboxPosition,
  positionCursor,
  positionIn,
  type Replay,
  replayArrivals
} from "./gmail-imap-inbox-position.js"
import { mailboxPaths } from "./gmail-imap-session.js"

export interface InboxFeed {
  accountId: string
  email: string
  client: ImapFlow
  position: InboxPosition
  streams: number
  work: Promise<void>
  closed: AbortController
}

export interface CaughtUp {
  cursor: string
  truncated: boolean
  occurrences: ReadonlyArray<EventOccurrence>
}

export const replayBatchSize = 50

export const openInboxFeed = async (
  client: ImapFlow,
  account: GmailImapAccount
): Promise<InboxFeed> => {
  client.on("error", () => undefined)
  await client.connect()
  const newestId = await newestMessageId(client, (await mailboxPaths(client)).all)
  const inbox = await client.mailboxOpen("INBOX")
  const feed: InboxFeed = {
    accountId: account.id,
    email: account.email,
    client,
    position: { uidValidity: String(inbox.uidValidity), uid: inbox.uidNext - 1, newestId },
    streams: 0,
    work: Promise.resolve(),
    closed: new AbortController()
  }
  client.on("close", () => feed.closed.abort())
  return feed
}

export const feedCursor = (feed: InboxFeed): string => positionCursor(feed.position)

export const catchUp = async (
  feed: InboxFeed,
  cursor: string | null | undefined
): Promise<CaughtUp> => {
  if (cursor == null) return { cursor: feedCursor(feed), truncated: false, occurrences: [] }

  const from = positionIn(cursor, feed.position.uidValidity)
  if (from === undefined) return { cursor: feedCursor(feed), truncated: true, occurrences: [] }

  const occurrences: Array<EventOccurrence> = []
  await replayBatches(feed, from, feed.position.uid, (replay) =>
    occurrences.push(...replay.occurrences)
  )
  return { cursor, truncated: false, occurrences }
}

export const drainArrivals = (
  feed: InboxFeed,
  publish: (occurrences: ReadonlyArray<EventOccurrence>) => void
): Promise<void> =>
  replayBatches(feed, feed.position, Number.MAX_SAFE_INTEGER, (replay) => {
    publish(replay.occurrences)
    feed.position = replay.position
  })

export const enqueue = <T>(feed: InboxFeed, task: () => Promise<T>): Promise<T> => {
  const run = feed.work.then(task)
  feed.work = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

const replayBatches = async (
  feed: InboxFeed,
  from: InboxPosition,
  through: number,
  onBatch: (replay: Replay) => void
): Promise<void> => {
  const uids = await uidsAfter(feed, from.uid, through)
  let position = from
  for (let start = 0; start < uids.length; start += replayBatchSize) {
    const arrivals = await fetchArrivals(feed.client, uids.slice(start, start + replayBatchSize), [
      inboxLabel
    ])
    const replay = replayArrivals(arrivals, position, feed.email)
    onBatch(replay)
    position = replay.position
  }
}

const uidsAfter = async (feed: InboxFeed, after: number, through: number): Promise<Array<number>> =>
  (await newestFirst(feed.client, { uid: `${after + 1}:*` }))
    .filter((uid) => uid > after && uid <= through)
    .toReversed()

const newestMessageId = async (client: ImapFlow, allMail: string): Promise<bigint> => {
  const mailbox = await client.mailboxOpen(allMail, { readOnly: true })
  if (mailbox.exists === 0) return 0n

  const newest = await client.fetchOne("*", { uid: true })
  return newest === false ? 0n : BigInt(newest.emailId ?? 0)
}

const inboxLabel = "\\Inbox"
