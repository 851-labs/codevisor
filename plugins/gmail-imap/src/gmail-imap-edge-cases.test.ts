import { toolText } from "@codevisor/plugin-kit/test-support"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { gmailImapAccount } from "./gmail-imap-account.js"
import { smtpSender } from "./gmail-imap-smtp.js"
import {
  accountMeta,
  callTool,
  connectGmailImap,
  type FakeGmail,
  fakeEmail,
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

const htmlWithAttachment = [
  `From: shop@x.io`,
  `To: ${fakeEmail}`,
  "Subject: Receipt",
  'Content-Type: multipart/mixed; boundary="b"',
  "",
  "--b",
  "Content-Type: text/html; charset=UTF-8",
  "",
  "<p>Paid <b>$5</b></p>",
  "--b",
  'Content-Type: application/pdf; name="receipt.pdf"',
  'Content-Disposition: attachment; filename="receipt.pdf"',
  "Content-Transfer-Encoding: base64",
  "",
  Buffer.from("pdf").toString("base64"),
  "--b--",
  ""
].join("\r\n")

describe("gmail-imap edge cases", () => {
  it("reads an HTML-only message and names its attachments", async () => {
    const connected = await connectGmailImap(gmail)
    const message = gmail.mailbox.add(htmlWithAttachment, ["\\Inbox"], ["\\Seen", "\\Flagged"])

    const result = await callTool(connected, "read_message", { messageId: gmailId(message.msgId) })

    expect(result.structuredContent).toMatchObject({
      body: "Paid $5",
      labels: ["INBOX", "STARRED"],
      attachments: [{ filename: "receipt.pdf", mimeType: "application/pdf", size: 3 }]
    })
  })

  it("returns empty results when nothing matches", async () => {
    const connected = await connectGmailImap(gmail)

    const messages = await callTool(connected, "search_messages", { query: "from:nobody" })
    const threads = await callTool(connected, "search_threads", { query: "from:nobody" })

    expect(messages.structuredContent).toEqual({ messages: [] })
    expect(threads.structuredContent).toEqual({ threads: [] })
  })

  it("explains unknown threads and drafts", async () => {
    const connected = await connectGmailImap(gmail)

    const thread = await callTool(connected, "read_thread", { threadId: "abc" })
    const draft = await callTool(connected, "send", { draftId: "abc", confirm: true })

    expect(toolText(thread)).toBe("No thread with id abc in this mailbox.")
    expect(toolText(draft)).toBe("No draft with id abc in this mailbox.")
  })

  it("refuses to change only a label's color", async () => {
    const connected = await connectGmailImap(gmail)
    gmail.mailbox.userLabels.add("Bills")

    const result = await callTool(connected, "update_label", {
      label: "Bills",
      labelListVisibility: "labelHide"
    })

    expect(toolText(result)).toContain("Label colors and visibility can't be set")
  })

  it("still reports a sent message's thread when Gmail hasn't filed the sent copy yet", async () => {
    const connected = await connectGmailImap(gmail)
    const original = gmail.mailbox.deliver({ from: "ana@acme.com", subject: "Plan", body: "?" })
    gmail.mailbox.filesSentMail = false

    const result = await callTool(connected, "reply", {
      messageId: gmailId(original.msgId),
      body: "Yes",
      confirm: true
    })

    expect(result.structuredContent).toMatchObject({
      messageId: "",
      threadId: gmailId(original.thrId)
    })
  })

  it("reports an SMTP sign-in rejection as a rejected app password", async () => {
    const account = gmailImapAccount(accountMeta({ appPassword: "zzzzzzzzzzzzzzzz" }))!
    const send = smtpSender({ host: "127.0.0.1", port: gmail.smtpPort, secure: false }, account)

    const sent = send({
      raw: "Subject: x\r\n\r\nx\r\n",
      envelope: { from: fakeEmail, to: [fakeEmail] }
    })

    await expect(sent).rejects.toThrow("Google rejected the app password.")
  })

  it("reports when Gmail can't be reached", async () => {
    const account = gmailImapAccount(accountMeta())!
    await gmail.close()
    const send = smtpSender({ host: "127.0.0.1", port: gmail.smtpPort, secure: false }, account)

    const sent = send({
      raw: "Subject: x\r\n\r\nx\r\n",
      envelope: { from: fakeEmail, to: [fakeEmail] }
    })

    await expect(sent).rejects.toThrow("Gmail returned an error:")
  })
})
