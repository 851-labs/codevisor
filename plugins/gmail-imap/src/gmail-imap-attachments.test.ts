import { readFile, truncate } from "node:fs/promises"
import { basename, join } from "node:path"

import { openStream, toolText } from "@codevisor/plugin-kit/test-support"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

import {
  invoiceMail,
  invoiceMessageId,
  lastSent,
  logoBytes,
  pdfBytes,
  scriptBytes,
  sentFiles,
  sentText,
  writtenFile
} from "./fake-attachments-test-support.js"
import { headerOf } from "./fake-mailbox-test-support.js"
import { localGmailFiles } from "./gmail-files.js"
import {
  accountMeta,
  callTool,
  connectGmailImap,
  type FakeGmail,
  fakeEmail,
  gmailId,
  startFakeGmail,
  temporaryFolder
} from "./gmail-imap-test-support.js"

let gmail: FakeGmail

const savedFiles = z.object({
  attachments: z.array(z.object({ filename: z.string(), path: z.string(), size: z.number() }))
})
const draftResult = z.object({ draftId: z.string() }).loose()

beforeEach(async () => {
  gmail = await startFakeGmail()
})

afterEach(async () => {
  await gmail.close()
})

const deliverInvoice = () => gmail.mailbox.add(invoiceMail(fakeEmail), ["\\Inbox"], [])

const connectWithFolder = async () => {
  const folder = await temporaryFolder()
  return { folder, connected: await connectGmailImap(gmail, localGmailFiles(folder)) }
}

const approxSize = (bytes: number) => expect.closeTo(bytes, -1)

describe("gmail-imap attachments", () => {
  it("lists files with decoded names wherever mail is listed, and inline images only when reading", async () => {
    const connected = await connectGmailImap(gmail)
    const invoice = deliverInvoice()
    const files = [
      {
        id: "2",
        filename: "Rechnung März.pdf",
        mimeType: "application/pdf",
        size: approxSize(pdfBytes.length)
      },
      { id: "3", filename: "attachment.ics", mimeType: "text/calendar", size: expect.any(Number) },
      {
        id: "4",
        filename: "../../evil.sh",
        mimeType: "application/x-sh",
        size: approxSize(scriptBytes.length)
      }
    ]

    const search = await callTool(connected, "search_messages", { query: "subject:invoice" })
    const threads = await callTool(connected, "search_threads", { query: "subject:invoice" })
    const read = await callTool(connected, "read_message", { messageId: gmailId(invoice.msgId) })

    expect(search.structuredContent).toEqual({
      messages: [expect.objectContaining({ attachments: files })]
    })
    expect(threads.structuredContent).toEqual({
      threads: [
        expect.objectContaining({
          attachments: files.map((file) => ({ messageId: gmailId(invoice.msgId), ...file }))
        })
      ]
    })
    expect(read.structuredContent).toMatchObject({
      body: "Invoice attached.",
      attachments: [
        { id: "1.2", filename: "logo.png", mimeType: "image/png", inline: true },
        ...files
      ]
    })
  })

  it("says in message.received which files a new message has", async () => {
    const connected = await connectGmailImap(gmail)
    const controller = new AbortController()
    const stream = await openStream(
      connected,
      { name: "message.received", arguments: {}, cursor: null, _meta: accountMeta() },
      controller.signal
    )

    deliverInvoice()
    const event = await connected.inbox.next("notifications/events/event", stream.subscriptionId)
    controller.abort()

    expect(event.params).toMatchObject({
      data: {
        attachments: [
          { id: "2", filename: "Rechnung März.pdf" },
          { id: "3", filename: "attachment.ics" },
          { id: "4", filename: "../../evil.sh" }
        ]
      }
    })
  })

  it("saves a message's files byte for byte under safe names, and inline images when named", async () => {
    const { folder, connected } = await connectWithFolder()
    const messageId = gmailId(deliverInvoice().msgId)

    const saved = savedFiles.parse(
      (await callTool(connected, "save_attachments", { messageId })).structuredContent
    )
    const logo = savedFiles.parse(
      (await callTool(connected, "save_attachments", { messageId, attachmentIds: ["logo.png"] }))
        .structuredContent
    )
    const unknown = await callTool(connected, "save_attachments", {
      messageId,
      attachmentIds: ["9"]
    })

    const [pdf, , script] = saved.attachments
    expect(saved.attachments.map((file) => file.filename)).toEqual([
      "Rechnung März.pdf",
      "attachment.ics",
      "../../evil.sh"
    ])
    expect(pdf).toMatchObject({ size: pdfBytes.length })
    expect(await readFile(pdf!.path)).toEqual(pdfBytes)
    expect(script!.path.startsWith(folder)).toBe(true)
    expect(basename(script!.path)).toBe("_.._evil.sh")
    expect(await readFile(script!.path)).toEqual(scriptBytes)
    expect(await readFile(logo.attachments[0]!.path)).toEqual(logoBytes)
    expect(toolText(unknown)).toBe(
      "No attachment 9. The message has logo.png (1.2), Rechnung März.pdf (2), attachment.ics (3), ../../evil.sh (4)."
    )
  })

  it("shortens a file name too long for the disk but keeps its extension", async () => {
    const { connected } = await connectWithFolder()
    const longName = `${"é".repeat(200)}.pdf`
    const message = gmail.mailbox.add(
      [
        "From: a@x.io",
        `To: ${fakeEmail}`,
        "Subject: Long",
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "Content-Type: text/plain",
        "",
        "See attached.",
        "--b",
        "Content-Type: application/pdf",
        `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(longName)}`,
        "",
        "pdf",
        "--b--",
        ""
      ].join("\r\n"),
      ["\\Inbox"],
      []
    )

    const saved = savedFiles.parse(
      (await callTool(connected, "save_attachments", { messageId: gmailId(message.msgId) }))
        .structuredContent
    )

    const [file] = saved.attachments
    expect(file?.filename).toBe(longName)
    expect(Buffer.byteLength(basename(file!.path))).toBeLessThanOrEqual(255)
    expect(basename(file!.path)).toMatch(/^é+\.pdf$/)
  })

  it("explains a message with nothing to save", async () => {
    const connected = await connectGmailImap(gmail)
    const plain = gmail.mailbox.deliver({ from: "a@x.io", subject: "Hi", body: "Hello" })

    const result = await callTool(connected, "save_attachments", {
      messageId: gmailId(plain.msgId)
    })

    expect(toolText(result)).toBe(`Message ${gmailId(plain.msgId)} has no attachments.`)
  })

  it("sends files from this machine intact, and replies without the original's files", async () => {
    const folder = await temporaryFolder()
    const connected = await connectGmailImap(gmail)
    const report = await writtenFile(folder, "Résumé 2026.pdf", pdfBytes)
    const notes = await writtenFile(folder, "notes.txt", Buffer.from("see you"))
    const invoice = deliverInvoice()

    const sent = await callTool(connected, "send", {
      to: "bo@x.io",
      subject: "Report",
      body: "Attached.",
      attachments: [report],
      confirm: true
    })
    const sentReport = await sentFiles(lastSent(gmail.mailbox))
    const replied = await callTool(connected, "reply", {
      messageId: gmailId(invoice.msgId),
      body: "Thanks",
      attachments: [notes],
      confirm: true
    })

    expect(sent.isError).toBeFalsy()
    expect(sentReport).toEqual([
      { filename: "Résumé 2026.pdf", mimeType: "application/pdf", content: pdfBytes }
    ])
    expect(replied.structuredContent).toMatchObject({ attachments: ["notes.txt"] })
    expect(await sentFiles(lastSent(gmail.mailbox))).toEqual([
      { filename: "notes.txt", mimeType: "text/plain", content: Buffer.from("see you") }
    ])
  })

  it("keeps a draft's files through updates until they're removed, and sends the result", async () => {
    const folder = await temporaryFolder()
    const connected = await connectGmailImap(gmail)
    const first = await writtenFile(folder, "a.pdf", pdfBytes)
    const second = await writtenFile(folder, "b.csv", Buffer.from("x,y\n1,2\n"))

    const created = await callTool(connected, "create_draft", {
      to: "bo@x.io",
      subject: "Files",
      body: "v1",
      attachments: [first]
    })
    const reworded = await callTool(connected, "update_draft", {
      draftId: draftResult.parse(created.structuredContent).draftId,
      body: "v2"
    })
    const swapped = await callTool(connected, "update_draft", {
      draftId: draftResult.parse(reworded.structuredContent).draftId,
      removeAttachments: ["a.pdf"],
      attachments: [second]
    })
    const draftId = draftResult.parse(swapped.structuredContent).draftId
    const refused = await callTool(connected, "send", {
      draftId,
      attachments: [first],
      confirm: true
    })
    await callTool(connected, "send", { draftId, confirm: true })

    expect(created.structuredContent).toMatchObject({ attachments: ["a.pdf"] })
    expect(reworded.structuredContent).toMatchObject({ attachments: ["a.pdf"] })
    expect(swapped.structuredContent).toMatchObject({ attachments: ["b.csv"] })
    expect(toolText(refused)).toBe(
      "send can't change a draft's attachments. Change them with update_draft, then send the draft."
    )
    const delivered = lastSent(gmail.mailbox)
    expect(await sentText(delivered)).toBe("v2")
    expect(await sentFiles(delivered)).toEqual([
      { filename: "b.csv", mimeType: "text/csv", content: Buffer.from("x,y\n1,2\n") }
    ])
  })

  it("keeps images pasted into a draft written in Gmail when an agent updates it", async () => {
    const connected = await connectGmailImap(gmail)
    const draft = gmail.mailbox.add(invoiceMail("bo@x.io"), ["\\Draft"], ["\\Draft", "\\Seen"])

    const updated = await callTool(connected, "update_draft", {
      draftId: gmailId(draft.msgId),
      body: "Updated."
    })

    expect(updated.structuredContent).toMatchObject({
      attachments: ["logo.png", "Rechnung März.pdf", "attachment.ics", "../../evil.sh"]
    })
  })

  it("forwards a message with its files, minus the ones left out, and drafts forwards too", async () => {
    const connected = await connectGmailImap(gmail)
    const messageId = gmailId(deliverInvoice().msgId)

    const forwarded = await callTool(connected, "forward", {
      messageId,
      to: "bo@x.io",
      body: "FYI",
      removeAttachments: ["attachment.ics", "4"],
      confirm: true
    })
    const delivered = lastSent(gmail.mailbox)
    const drafted = await callTool(connected, "create_draft", {
      forwardMessageId: messageId,
      body: ""
    })

    expect(forwarded.structuredContent).toMatchObject({
      to: "bo@x.io",
      subject: "Fwd: Invoice",
      attachments: ["Rechnung März.pdf"]
    })
    expect(headerOf(delivered ?? "", "In-Reply-To")).toBe(invoiceMessageId)
    expect(await sentText(delivered)).toBe(
      [
        "FYI",
        "",
        "---------- Forwarded message ---------",
        "From: Ana <ana@acme.com>",
        "Date: Tue, 08 Dec 2026 15:04:00 +0000",
        "Subject: Invoice",
        `To: ${fakeEmail}`,
        "",
        "Invoice attached."
      ].join("\n")
    )
    expect(await sentFiles(delivered)).toEqual([
      { filename: "Rechnung März.pdf", mimeType: "application/pdf", content: pdfBytes }
    ])
    expect(drafted.structuredContent).toMatchObject({
      subject: "Fwd: Invoice",
      attachments: ["Rechnung März.pdf", "attachment.ics", "../../evil.sh"]
    })
  })

  it("explains files it can't attach before anything is sent", async () => {
    const folder = await temporaryFolder()
    const connected = await connectGmailImap(gmail)
    const huge = await writtenFile(folder, "huge.zip", Buffer.alloc(0))
    await truncate(huge, 25_000_001)
    const halves = await Promise.all(
      ["one.bin", "two.bin"].map((name) => writtenFile(folder, name, Buffer.alloc(13_000_000)))
    )
    const program = await writtenFile(folder, "setup.exe", Buffer.from("MZ"))
    const sendWith = (attachments: Array<string>) =>
      callTool(connected, "send", {
        to: "bo@x.io",
        subject: "Files",
        body: "",
        attachments,
        confirm: true
      })

    const results = await Promise.all([
      sendWith(["notes.txt"]),
      sendWith([join(folder, "missing.pdf")]),
      sendWith([folder]),
      sendWith([huge]),
      sendWith(halves),
      sendWith([program])
    ])

    expect(results.map(toolText)).toEqual([
      "Attach files by absolute path, such as /Users/ana/report.pdf: notes.txt",
      `No file at ${join(folder, "missing.pdf")}.`,
      `${folder} isn't a file. Attach files one by one, or zip a folder first.`,
      "huge.zip is 25.0 MB. Gmail allows 25 MB of attachments per email; share bigger files with a link instead.",
      "The attachments add up to 26.0 MB. Gmail allows 25 MB per email; share bigger files with a link instead, or split them across emails.",
      "Gmail doesn't allow .exe files as attachments, even zipped, so setup.exe can't be attached. Share it with a link instead."
    ])
    expect(gmail.mailbox.outbox).toEqual([])
  })
})
