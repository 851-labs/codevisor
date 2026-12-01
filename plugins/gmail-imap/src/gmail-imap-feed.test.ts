import type { EventOccurrence } from "@codevisor/plugin-kit"
import { afterEach, beforeEach, expect, it } from "vitest"

import { gmailImapAccount } from "./gmail-imap-account.js"
import {
  drainArrivals,
  feedCursor,
  type InboxFeed,
  openInboxFeed,
  replayBatchSize
} from "./gmail-imap-feed.js"
import { imapClient } from "./gmail-imap-session.js"
import { accountMeta, type FakeGmail, gmailId, startFakeGmail } from "./gmail-imap-test-support.js"

let gmail: FakeGmail
let feed: InboxFeed

beforeEach(async () => {
  gmail = await startFakeGmail()
  const account = gmailImapAccount(accountMeta())!
  feed = await openInboxFeed(
    imapClient({ host: "127.0.0.1", port: gmail.imapPort, secure: false }, account),
    account
  )
})

afterEach(async () => {
  await feed.client.logout().catch(() => undefined)
  await gmail.close()
})

it("moves the saved position only after each batch has been passed on", async () => {
  const delivered = Array.from({ length: replayBatchSize + 10 }, (_, index) =>
    gmail.mailbox.deliver({ from: "a@x.io", subject: `n${index}`, body: "x" })
  )
  const batches: Array<{
    positionWhilePublishing: string
    occurrences: ReadonlyArray<EventOccurrence>
  }> = []

  await drainArrivals(feed, (occurrences) => {
    batches.push({ positionWhilePublishing: feedCursor(feed), occurrences })
  })

  const endOfFirstBatch = delivered[replayBatchSize - 1]!
  const newest = delivered.at(-1)!
  expect(batches.map((batch) => batch.positionWhilePublishing)).toEqual([
    "1:0:0",
    `1:${endOfFirstBatch.uid}:${gmailId(endOfFirstBatch.msgId)}`
  ])
  expect(batches.map((batch) => batch.occurrences.length)).toEqual([replayBatchSize, 10])
  expect(feedCursor(feed)).toBe(`1:${newest.uid}:${gmailId(newest.msgId)}`)
})

it("keeps its position when passing mail on fails, so the next drain retries it", async () => {
  const arrived = gmail.mailbox.deliver({ from: "a@x.io", subject: "Ping", body: "x" })

  const failed = drainArrivals(feed, () => {
    throw new Error("stream closed")
  })
  await expect(failed).rejects.toThrow("stream closed")
  const retried: Array<string> = []
  await drainArrivals(feed, (occurrences) =>
    retried.push(...occurrences.map((occurrence) => occurrence.eventId))
  )

  expect(retried).toEqual([gmailId(arrived.msgId)])
})
