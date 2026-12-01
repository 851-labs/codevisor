import { receivedOccurrence } from "@codevisor/plugin-gmail/gmail-history"
import {
  type Clock,
  createEventStreams,
  type EventsStreamParams,
  type StreamClosed,
  type StreamExtra
} from "@codevisor/plugin-kit"

import type { GmailImapAccount } from "./gmail-imap-account.js"
import { gmailImapError } from "./gmail-imap-errors.js"
import {
  catchUp,
  enqueue,
  feedCursor,
  type InboxFeed,
  newArrivals,
  openInboxFeed
} from "./gmail-imap-feed.js"
import type { MailHost } from "./gmail-imap-hosts.js"
import { imapClient, listeningAutoIdleDelayMs } from "./gmail-imap-session.js"

export interface GmailImapPush {
  open(
    params: EventsStreamParams,
    account: GmailImapAccount,
    extra: StreamExtra
  ): Promise<StreamClosed>
}

export const gmailImapStreamLifetimeMs = 60 * 60_000

export const createGmailImapPush = (host: MailHost, clock: Clock): GmailImapPush => {
  const feeds = new Map<string, Promise<InboxFeed>>()
  const cursors = new Map<string, string>()
  const streams = createEventStreams({
    clock,
    heartbeatCursor: (stream) => cursors.get(String(stream.accountId)) ?? null
  })

  const drain = async (feed: InboxFeed): Promise<void> => {
    const messages = await newArrivals(feed)
    const cursor = feedCursor(feed)
    cursors.set(feed.accountId, cursor)
    for (const message of messages)
      streams.publish(
        receivedOccurrence(message, cursor),
        (stream) => stream.accountId === feed.accountId
      )
  }

  const startFeed = async (account: GmailImapAccount): Promise<InboxFeed> => {
    const feed = await openInboxFeed(imapClient(host, account, listeningAutoIdleDelayMs), account)
    cursors.set(account.id, feedCursor(feed))
    feed.client.on("exists", () => {
      enqueue(feed, () => drain(feed)).catch(() => feed.closed.abort())
    })
    feed.closed.signal.addEventListener("abort", () => feeds.delete(account.id), { once: true })
    return feed
  }

  const joinFeed = async (account: GmailImapAccount): Promise<InboxFeed> => {
    const existing = feeds.get(account.id)
    const pending = existing ?? startFeed(account)
    if (existing === undefined) feeds.set(account.id, pending)
    const feed = await pending.catch((error: unknown) => {
      feeds.delete(account.id)
      throw gmailImapError(error)
    })
    feed.streams += 1
    return feed
  }

  const leaveFeed = (feed: InboxFeed): void => {
    feed.streams -= 1
    if (feed.streams > 0) return

    feeds.delete(feed.accountId)
    feed.closed.abort()
    void feed.client.logout().catch(() => undefined)
  }

  return {
    open: async (params, account, extra) => {
      const feed = await joinFeed(account)
      const caughtUp = await enqueue(feed, () => catchUp(feed, params.cursor)).catch(
        (error: unknown) => {
          leaveFeed(feed)
          throw gmailImapError(error)
        }
      )
      const opening = {
        name: params.name,
        accountId: account.id,
        position: { cursor: feedCursor(feed), truncated: caughtUp.truncated },
        backlog: caughtUp.messages.map((message) => receivedOccurrence(message, feedCursor(feed))),
        lifetimeMs: gmailImapStreamLifetimeMs
      }
      const signal = AbortSignal.any([extra.mcpReq.signal, feed.closed.signal])
      return streams
        .open(opening, { mcpReq: { ...extra.mcpReq, signal } })
        .finally(() => leaveFeed(feed))
    }
  }
}
