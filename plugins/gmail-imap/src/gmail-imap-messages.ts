import type { FetchMessageObject } from "imapflow"
import PostalMime, { decodeWords, type Email } from "postal-mime"

import type { GmailMessage, GmailPart } from "./gmail-api.js"
import { plainTextBody } from "./gmail-body.js"
import { gmailIdOf } from "./gmail-imap-ids.js"
import { labelIdsOf } from "./gmail-imap-labels.js"
import { attachmentsOf } from "./gmail-imap-structure.js"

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
    payload,
    attachments: attachmentsOf(fetched.bodyStructure)
  }
}

const payloadOf = (email: Email): GmailPart => ({
  mimeType: "multipart/mixed",
  headers: email.headers.map((header) => ({
    name: header.originalKey,
    value: decodeWords(header.value)
  })),
  parts: [...textPart("text/plain", email.text), ...textPart("text/html", email.html)]
})

const textPart = (mimeType: string, text: string | undefined): Array<GmailPart> => {
  if (text === undefined || text === "") return []

  return [{ mimeType, body: { data: Buffer.from(text, "utf8").toString("base64url") } }]
}

const snippetOf = (payload: GmailPart): string =>
  plainTextBody(payload).replace(/\s+/g, " ").trim().slice(0, snippetChars)

const dateOf = (value: Date | string | undefined): Date => {
  if (value instanceof Date) return value

  return new Date(value ?? 0)
}

const snippetChars = 200
