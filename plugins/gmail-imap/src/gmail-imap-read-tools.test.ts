import { toolText } from "@codevisor/plugin-kit/test-support"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

import {
  accountMeta,
  callTool,
  connectGmailImap,
  type FakeGmail,
  gmailId,
  startFakeGmail
} from "./gmail-imap-test-support.js"

let gmail: FakeGmail

const searchPage = z.object({
  messages: z.array(z.object({ subject: z.string() })),
  nextPageToken: z.string()
})

beforeEach(async () => {
  gmail = await startFakeGmail()
})

afterEach(async () => {
  await gmail.close()
})

describe("gmail-imap read tools", () => {
  it("searches with Gmail syntax and returns the OAuth plugin's message ids and summaries", async () => {
    const connected = await connectGmailImap(gmail)
    const launch = gmail.mailbox.deliver({
      from: "Ana <ana@acme.com>",
      subject: "Launch plan",
      body: "Can we ship Friday?"
    })
    gmail.mailbox.deliver({ from: "bo@example.com", subject: "Lunch", body: "Tacos?" })

    const result = await callTool(connected, "search_messages", { query: "from:ana" })

    expect(result.structuredContent).toEqual({
      messages: [
        expect.objectContaining({
          id: gmailId(launch.msgId),
          threadId: gmailId(launch.thrId),
          from: "Ana <ana@acme.com>",
          subject: "Launch plan",
          labels: ["INBOX", "UNREAD"],
          snippet: "Can we ship Friday?"
        })
      ]
    })
  })

  it("pages results newest first", async () => {
    const connected = await connectGmailImap(gmail)
    for (const subject of ["one", "two", "three"])
      gmail.mailbox.deliver({ from: "a@x.io", subject, body: subject })

    const first = await callTool(connected, "search_messages", { query: "", maxResults: 2 })
    const page = searchPage.parse(first.structuredContent)
    const second = await callTool(connected, "search_messages", {
      query: "",
      maxResults: 2,
      pageToken: page.nextPageToken
    })

    expect(page.messages.map((message) => message.subject)).toEqual(["three", "two"])
    expect(second.structuredContent).toEqual({
      messages: [expect.objectContaining({ subject: "one" })]
    })
  })

  it("reads a whole thread oldest first and groups thread search results", async () => {
    const connected = await connectGmailImap(gmail)
    const first = gmail.mailbox.deliver({ from: "a@x.io", subject: "Plan", body: "Ready?" })
    gmail.mailbox.deliver({
      from: "a@x.io",
      subject: "Re: Plan",
      body: "Still there?",
      inReplyTo: /Message-ID: (.*)/.exec(first.raw)?.[1]?.trim() ?? ""
    })

    const threads = await callTool(connected, "search_threads", { query: "plan" })
    const thread = await callTool(connected, "read_thread", { threadId: gmailId(first.thrId) })

    expect(threads.structuredContent).toEqual({
      threads: [expect.objectContaining({ id: gmailId(first.thrId), messages: 2 })]
    })
    expect(thread.structuredContent).toMatchObject({
      threadId: gmailId(first.thrId),
      messages: [{ body: "Ready?" }, { body: "Still there?" }]
    })
  })

  it("reads one message with its full body", async () => {
    const connected = await connectGmailImap(gmail)
    const message = gmail.mailbox.deliver({ from: "a@x.io", subject: "Hi", body: "Hello there" })

    const result = await callTool(connected, "read_message", { messageId: gmailId(message.msgId) })

    expect(result.structuredContent).toMatchObject({ subject: "Hi", body: "Hello there" })
  })

  it("explains a message id that isn't in the mailbox", async () => {
    const connected = await connectGmailImap(gmail)

    const result = await callTool(connected, "read_message", { messageId: "not-an-id" })

    expect(result.isError).toBe(true)
    expect(toolText(result)).toBe("No message with id not-an-id in this mailbox.")
  })

  it("lists only the account's own address to send from", async () => {
    const connected = await connectGmailImap(gmail)

    const result = await callTool(connected, "list_send_as", {})

    expect(result.structuredContent).toEqual({
      addresses: [{ email: "me@example.com", default: true }]
    })
  })

  it("tells the agent when Google rejects the app password, without echoing it", async () => {
    const connected = await connectGmailImap(gmail)

    const result = await callTool(
      connected,
      "list_labels",
      {},
      accountMeta({ appPassword: "zzzzzzzzzzzzzzzz" })
    )

    expect(result.isError).toBe(true)
    expect(toolText(result)).toBe(
      "Google rejected the app password. Create a new one and update the account in Settings › Plugins › Gmail."
    )
  })

  it("asks for an account when none is connected", async () => {
    const connected = await connectGmailImap(gmail)

    const result = await callTool(connected, "list_labels", {}, {})

    expect(toolText(result)).toContain("A connected Gmail account is required")
  })
})
