import { anyResult, openStream } from "@codevisor/plugin-kit/test-support"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  accountMeta,
  connectGmailImap,
  type FakeGmail,
  gmailId,
  startFakeGmail
} from "./gmail-imap-test-support.js"

let gmail: FakeGmail

beforeEach(async () => {
  gmail = await startFakeGmail()
})

afterEach(async () => {
  await gmail.close()
})

const streamParams = (cursor: string | null, meta = accountMeta()) => ({
  name: "message.received",
  arguments: {},
  cursor,
  _meta: meta
})

describe("gmail-imap message.received", () => {
  it("wakes on new inbox mail with the OAuth plugin's event id and payload, skipping mail you sent", async () => {
    const connected = await connectGmailImap(gmail)
    const controller = new AbortController()
    const stream = await openStream(connected, streamParams(null), controller.signal)

    gmail.mailbox.sent(
      "me@example.com",
      ["me@example.com"],
      "From: me@example.com\r\nSubject: Note\r\n\r\nself\r\n"
    )
    const arrived = gmail.mailbox.deliver({
      from: "Ana <ana@acme.com>",
      subject: "Ping",
      body: "Are you there?"
    })
    const event = await connected.inbox.next("notifications/events/event", stream.subscriptionId)
    controller.abort()

    expect(stream.active.params).toMatchObject({ cursor: "1:0:0", truncated: false })
    expect(event.params).toMatchObject({
      eventId: gmailId(arrived.msgId),
      name: "message.received",
      cursor: `1:2:${gmailId(arrived.msgId)}`,
      data: {
        messageId: gmailId(arrived.msgId),
        threadId: gmailId(arrived.thrId),
        from: { email: "ana@acme.com", name: "Ana" },
        to: ["me@example.com"],
        cc: [],
        subject: "Ping",
        snippet: "Are you there?",
        labels: ["INBOX", "UNREAD"]
      }
    })
  })

  it("replays mail that arrived since the saved cursor, and starts fresh from a foreign cursor", async () => {
    const connected = await connectGmailImap(gmail)
    const old = gmail.mailbox.deliver({ from: "a@x.io", subject: "Old", body: "old" })
    const missed = gmail.mailbox.deliver({ from: "a@x.io", subject: "Missed", body: "new" })

    const resumed = await openStream(connected, streamParams(`1:1:${gmailId(old.msgId)}`))
    const backlog = await connected.inbox.next("notifications/events/event", resumed.subscriptionId)
    const foreign = await openStream(connected, streamParams("123456"))

    expect(backlog.params).toMatchObject({
      eventId: gmailId(missed.msgId),
      cursor: `1:2:${gmailId(missed.msgId)}`
    })
    expect(foreign.active.params).toMatchObject({
      cursor: `1:2:${gmailId(missed.msgId)}`,
      truncated: true
    })
  })

  it("refuses a stream when Google rejects the app password", async () => {
    const { client } = await connectGmailImap(gmail)

    const opened = client.request(
      {
        method: "events/stream",
        params: streamParams(null, accountMeta({ appPassword: "zzzzzzzzzzzzzzzz" }))
      },
      anyResult
    )

    await expect(opened).rejects.toMatchObject({ code: -32024 })
  })

  it("replays everything since the saved position oldest first, each event carrying its own position", async () => {
    const connected = await connectGmailImap(gmail)
    const delivered = Array.from({ length: 120 }, (_, index) =>
      gmail.mailbox.deliver({ from: "a@x.io", subject: `n${index}`, body: "x" })
    )

    const live = await openStream(connected, streamParams(null))
    const resumed = await openStream(connected, streamParams("1:0:0"))
    const replayed = connected.inbox.forSubscription(resumed.subscriptionId).slice(1)

    const newest = delivered.at(-1)!
    expect(live.active.params).toMatchObject({ cursor: `1:120:${gmailId(newest.msgId)}` })
    expect(resumed.active.params).toMatchObject({ cursor: "1:0:0", truncated: false })
    expect(replayed.map((event) => event.params?.eventId)).toEqual(
      delivered.map((message) => gmailId(message.msgId))
    )
    expect(replayed.map((event) => event.params?.cursor)).toEqual(
      delivered.map((message) => `1:${message.uid}:${gmailId(message.msgId)}`)
    )
  })

  it("doesn't fire for mail moved back into the inbox", async () => {
    const connected = await connectGmailImap(gmail)
    const old = gmail.mailbox.deliver({ from: "a@x.io", subject: "Old", body: "old" })
    const stream = await openStream(connected, streamParams(null))

    gmail.mailbox.archive(old)
    gmail.mailbox.moveBackToInbox(old)
    const fresh = gmail.mailbox.deliver({ from: "a@x.io", subject: "Fresh", body: "new" })
    await connected.inbox.next("notifications/events/event", stream.subscriptionId)

    const events = connected.inbox
      .forSubscription(stream.subscriptionId)
      .filter((notification) => notification.method === "notifications/events/event")
    expect(events.map((event) => event.params?.eventId)).toEqual([gmailId(fresh.msgId)])
  })

  it("doesn't offer polling", async () => {
    const { client } = await connectGmailImap(gmail)

    const polled = client.request(
      { method: "events/poll", params: { name: "message.received", arguments: {} } },
      anyResult
    )

    await expect(polled).rejects.toMatchObject({ code: -32026 })
  })

  it("reports an upstream error when Gmail can't be reached", async () => {
    const { client } = await connectGmailImap(gmail)
    await gmail.close()

    const opened = client.request(
      { method: "events/stream", params: streamParams(null) },
      anyResult
    )

    await expect(opened).rejects.toMatchObject({ code: -32603 })
  })
})
