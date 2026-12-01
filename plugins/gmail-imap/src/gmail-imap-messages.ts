import type { GmailMessage, GmailPart } from "@codevisor/plugin-gmail/gmail-api"
import { plainTextBody } from "@codevisor/plugin-gmail/gmail-body"
import type { FetchMessageObject } from "imapflow"
import PostalMime, { type Attachment, decodeWords, type Email } from "postal-mime"

import { gmailIdOf } from "./gmail-imap-ids.js"
import { labelIdsOf } from "./gmail-imap-labels.js"

export const gmailMessageOf = async (
  fetched: FetchMessageObject,
  extraLabels: ReadonlyArray<string> = []
): Promise<GmailMessage> => {
  const email = await PostalMime.parse(fetched.source ?? "")
  const payload = payloadOf(email)
  return {
    id: gmailIdOf(fetched.emailId),
    threadId: gmailIdOf(fetched.threadId),
    labelIds: labelIdsOf(
      new Set([...(fetched.labels ?? []), ...extraLabels]),
      fetched.flags ?? new Set()
    ),
    snippet: snippetOf(payload),
    internalDate: String(dateOf(fetched.internalDate).getTime()),
    payload
  }
}

const payloadOf = (email: Email): GmailPart => ({
  mimeType: "multipart/mixed",
  headers: email.headers.map((header) => ({
    name: header.originalKey,
    value: decodeWords(header.value)
  })),
  parts: [
    ...textPart("text/plain", email.text),
    ...textPart("text/html", email.html),
    ...email.attachments.map(attachmentPart)
  ]
})

const textPart = (mimeType: string, text: string | undefined): Array<GmailPart> => {
  if (text === undefined || text === "") return []

  return [{ mimeType, body: { data: Buffer.from(text, "utf8").toString("base64url") } }]
}

const attachmentPart = (attachment: Attachment): GmailPart => ({
  mimeType: attachment.mimeType,
  filename: attachment.filename ?? "attachment",
  body: { size: byteLength(attachment.content) }
})

const byteLength = (content: ArrayBuffer | Uint8Array | string): number =>
  typeof content === "string" ? Buffer.byteLength(content) : content.byteLength

const snippetOf = (payload: GmailPart): string =>
  plainTextBody(payload).replace(/\s+/g, " ").trim().slice(0, snippetChars)

const dateOf = (value: Date | string | undefined): Date => {
  if (value instanceof Date) return value

  return new Date(value ?? 0)
}

const snippetChars = 200
