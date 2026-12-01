import { GmailApiError } from "@codevisor/plugin-gmail/gmail-api"

export const gmailIdOf = (decimal: string | undefined): string => BigInt(decimal ?? 0).toString(16)

export const imapIdOf = (gmailId: string, kind: "message" | "thread" | "draft"): string => {
  if (!hexId.test(gmailId)) throw notFoundError(kind, gmailId)

  return BigInt(`0x${gmailId}`).toString()
}

export const notFoundError = (kind: string, id: string): GmailApiError =>
  new GmailApiError(notFound, `No ${kind} with id ${id} in this mailbox.`)

const hexId = /^[0-9a-f]{1,16}$/
const notFound = 404
