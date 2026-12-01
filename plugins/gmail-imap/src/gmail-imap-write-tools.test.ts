import { toolText } from "@codevisor/plugin-kit/test-support"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { headerOf } from "./fake-mailbox-test-support.js"
import {
  callTool,
  connectGmailImap,
  type FakeGmail,
  gmailId,
  startFakeGmail
} from "./gmail-imap-test-support.js"

let gmail: FakeGmail

const draftResult = z.object({ draftId: z.string() }).loose()

beforeEach(async () => {
  gmail = await startFakeGmail()
})

afterEach(async () => {
  await gmail.close()
})

const drafts = () => gmail.mailbox.messages.filter((message) => message.labels.has("\\Draft"))

describe("gmail-imap writing", () => {
  it("drafts a reply in the thread, updates it under a new id, and sends it", async () => {
    const connected = await connectGmailImap(gmail)
    const original = gmail.mailbox.deliver({
      from: "Ana <ana@acme.com>",
      subject: "Plan",
      body: "Friday?"
    })

    const created = await callTool(connected, "create_draft", {
      inReplyToMessageId: gmailId(original.msgId),
      body: "Friday works."
    })
    const draft = draftResult.parse(created.structuredContent)
    const updated = await callTool(connected, "update_draft", {
      draftId: draft.draftId,
      body: "Friday works!"
    })
    const newId = draftResult.parse(updated.structuredContent).draftId
    const sent = await callTool(connected, "send", { draftId: newId, confirm: true })

    expect(created.structuredContent).toMatchObject({
      threadId: gmailId(original.thrId),
      to: "Ana <ana@acme.com>",
      subject: "Re: Plan"
    })
    expect(newId).not.toBe(draft.draftId)
    expect(drafts()).toEqual([])
    expect(gmail.mailbox.outbox).toEqual([
      expect.objectContaining({ from: "me@example.com", to: ["ana@acme.com"] })
    ])
    expect(sent.structuredContent).toEqual({
      messageId: expect.stringMatching(/^[0-9a-f]+$/),
      threadId: gmailId(original.thrId)
    })
  })

  it("sends new mail with bcc recipients on the envelope only, after confirmation", async () => {
    const connected = await connectGmailImap(gmail)

    const refused = await callTool(connected, "send", {
      to: "bo@x.io",
      subject: "Hi",
      body: "Hello"
    })
    const sent = await callTool(connected, "send", {
      to: "Bo <bo@x.io>",
      bcc: "cy@x.io",
      subject: "Hi",
      body: "Hello",
      confirm: true
    })

    expect(toolText(refused)).toContain("send requires confirm: true")
    expect(sent.isError).toBeFalsy()
    const [delivered] = gmail.mailbox.outbox
    expect(delivered?.to).toEqual(["bo@x.io", "cy@x.io"])
    expect(headerOf(delivered?.raw ?? "", "Bcc")).toBeUndefined()
    expect(headerOf(delivered?.raw ?? "", "From")).toBe("me@example.com")
  })

  it("replies in the thread", async () => {
    const connected = await connectGmailImap(gmail)
    const original = gmail.mailbox.deliver({
      from: "ana@acme.com",
      subject: "Plan",
      body: "Friday?"
    })

    const result = await callTool(connected, "reply", {
      messageId: gmailId(original.msgId),
      body: "Yes",
      confirm: true
    })

    expect(result.structuredContent).toMatchObject({
      threadId: gmailId(original.thrId),
      to: "ana@acme.com",
      subject: "Re: Plan"
    })
  })
})

describe("gmail-imap labels", () => {
  it("creates, applies, renames and deletes labels, and archives and marks read", async () => {
    const connected = await connectGmailImap(gmail)
    const message = gmail.mailbox.deliver({ from: "a@x.io", subject: "Receipt", body: "$5" })
    const ids = { messageIds: [gmailId(message.msgId)] }

    await callTool(connected, "create_label", { name: "Receipts" })
    await callTool(connected, "modify_labels", { ...ids, add: ["Receipts", "STARRED"] })
    await callTool(connected, "mark_read", ids)
    await callTool(connected, "archive", { threadIds: [gmailId(message.thrId)] })
    const renamed = await callTool(connected, "update_label", { label: "receipts", name: "Paid" })
    const labels = await callTool(connected, "list_labels", {})

    expect(renamed.structuredContent).toEqual({ label: { id: "Paid", name: "Paid", type: "user" } })
    expect([...message.labels]).toEqual(["\\Starred", "Paid"])
    expect(message.flags.has("\\Seen")).toBe(true)
    expect(labels.structuredContent).toMatchObject({
      labels: expect.arrayContaining([{ id: "Paid", name: "Paid", type: "user" }])
    })

    await callTool(connected, "delete_label", { label: "Paid" })
    await callTool(connected, "mark_unread", ids)
    expect([...message.labels]).toEqual(["\\Starred"])
    expect(message.flags.has("\\Seen")).toBe(false)
  })

  it("explains that colors can only be set in Gmail", async () => {
    const connected = await connectGmailImap(gmail)

    const result = await callTool(connected, "create_label", {
      name: "Red",
      color: { backgroundColor: "#fb4c2f", textColor: "#ffffff" }
    })

    expect(toolText(result)).toMatch(/^Label colors and visibility can't be set/)
    expect(gmail.mailbox.userLabels.size).toBe(0)
  })
})
