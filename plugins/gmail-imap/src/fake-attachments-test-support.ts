import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import PostalMime from "postal-mime"

import type { FakeMailbox } from "./fake-mailbox-test-support.js"

export const pdfBytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index))
export const logoBytes = Buffer.from("89504e470d0a1a0a", "hex")
export const scriptBytes = Buffer.from("#!/bin/sh\necho hi\n")

export const invoiceMessageId = "<invoice-1@acme.com>"

export const invoiceMail = (to: string): string =>
  [
    "From: Ana <ana@acme.com>",
    `To: ${to}`,
    "Subject: Invoice",
    "Date: Tue, 08 Dec 2026 15:04:00 +0000",
    `Message-ID: ${invoiceMessageId}`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="mixed"',
    "",
    "--mixed",
    'Content-Type: multipart/related; boundary="related"',
    "",
    "--related",
    "Content-Type: text/html; charset=UTF-8",
    "",
    '<p>Invoice attached.</p><img src="cid:logo@acme">',
    "--related",
    'Content-Type: image/png; name="logo.png"',
    'Content-Disposition: inline; filename="logo.png"',
    "Content-ID: <logo@acme>",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(logoBytes),
    "--related--",
    "--mixed",
    'Content-Type: application/pdf; name="=?UTF-8?B?UmVjaG51bmcgTcOkcnoucGRm?="',
    "Content-Disposition: attachment; filename*=UTF-8''Rechnung%20M%C3%A4rz.pdf",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(pdfBytes),
    "--mixed",
    "Content-Type: text/calendar; charset=UTF-8; method=REQUEST",
    "",
    "BEGIN:VCALENDAR",
    "END:VCALENDAR",
    "--mixed",
    'Content-Type: application/x-sh; name="../../evil.sh"',
    'Content-Disposition: attachment; filename="../../evil.sh"',
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(scriptBytes),
    "--mixed--",
    ""
  ].join("\r\n")

export interface SentFile {
  filename: string | null
  mimeType: string
  content: Buffer
}

export const sentFiles = async (raw: string | undefined): Promise<Array<SentFile>> => {
  const parsed = await PostalMime.parse(raw ?? "", { attachmentEncoding: "base64" })
  return parsed.attachments.map((attachment) => ({
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    content: contentOf(attachment.content)
  }))
}

const contentOf = (content: ArrayBuffer | Uint8Array | string): Buffer => {
  if (typeof content === "string") return Buffer.from(content, "base64")

  return Buffer.from(new Uint8Array(content))
}

export const sentText = async (raw: string | undefined): Promise<string> =>
  (await PostalMime.parse(raw ?? "")).text ?? ""

export const lastSent = (mailbox: FakeMailbox): string | undefined => mailbox.outbox.at(-1)?.raw

export const writtenFile = async (
  folder: string,
  name: string,
  content: Buffer
): Promise<string> => {
  const path = join(folder, name)
  await writeFile(path, content)
  return path
}

const base64Lines = (bytes: Buffer): string =>
  (bytes.toString("base64").match(/.{1,76}/g) ?? []).join("\r\n")
