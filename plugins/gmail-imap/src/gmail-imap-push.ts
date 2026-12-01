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
  drainArrivals,
  enqueue,
  feedCursor,
  type InboxFeed,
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
  const liveFeeds = new Map<string, InboxFeed>()
  const streams = createEventStreams({
    clock,
    heartbeatCursor: (stream) => {
      const feed = liveFeeds.get(String(stream.accountId))
      return feed === undefined ? null : feedCursor(feed)
    }
  })

  const drain = (feed: InboxFeed): Promise<void> =>
    drainArrivals(feed, (occurrences) => {
      for (const occurrence of occurrences)
        streams.publish(occurrence, (stream) => stream.accountId === feed.accountId)
    })

  const startFeed = async (account: GmailImapAccount): Promise<InboxFeed> => {
    const feed = await openInboxFeed(imapClient(host, account, listeningAutoIdleDelayMs), account)
    liveFeeds.set(account.id, feed)
    feed.client.on("exists", () => {
      enqueue(feed, () => drain(feed)).catch(() => feed.closed.abort())
    })
    feed.closed.signal.addEventListener("abort", () => forgetFeed(account.id), { once: true })
    return feed
  }

  const forgetFeed = (accountId: string): void => {
    feeds.delete(accountId)
    liveFeeds.delete(accountId)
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

    forgetFeed(feed.accountId)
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
        position: { cursor: caughtUp.cursor, truncated: caughtUp.truncated },
        backlog: caughtUp.occurrences,
        lifetimeMs: gmailImapStreamLifetimeMs
      }
      const signal = AbortSignal.any([extra.mcpReq.signal, feed.closed.signal])
      return streams
        .open(opening, { mcpReq: { ...extra.mcpReq, signal } })
        .finally(() => leaveFeed(feed))
    }
  }
}
