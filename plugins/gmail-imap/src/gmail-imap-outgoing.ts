import { randomUUID } from "node:crypto"

import type { Outgoing } from "@codevisor/plugin-gmail/gmail-api"
import PostalMime, { type Address } from "postal-mime"

export interface Envelope {
  [key: string]: unknown
  from: string
  to: Array<string>
}

export interface PreparedMessage {
  raw: string
  messageId: string
}

export const preparedMessage = (outgoing: Outgoing, email: string): PreparedMessage => {
  const raw = Buffer.from(outgoing.raw, "base64url").toString("utf8")
  const { head, body } = splitMessage(raw)
  const messageId = headerValue(head, "Message-ID") ?? newMessageId(email)
  const added = [
    ...missingHeader(head, "From", email),
    ...missingHeader(head, "Date", new Date().toUTCString()),
    ...missingHeader(head, "Message-ID", messageId)
  ]
  return { raw: [...added, head].join(crlf) + body, messageId }
}

export const deliverable = async (raw: string, email: string): Promise<DeliverableMessage> => {
  const parsed = await PostalMime.parse(raw)
  const recipients = [...(parsed.to ?? []), ...(parsed.cc ?? []), ...(parsed.bcc ?? [])]
  return {
    raw: withoutBcc(raw),
    envelope: { from: email, to: [...new Set(recipients.flatMap(addressesOf))] }
  }
}

export interface DeliverableMessage {
  raw: string
  envelope: Envelope
}

export const messageIdOf = (raw: string): string | undefined =>
  headerValue(splitMessage(raw).head, "Message-ID")

const splitMessage = (raw: string): { head: string; body: string } => {
  const end = raw.indexOf(crlf + crlf)
  if (end === -1) return { head: raw, body: "" }

  return { head: raw.slice(0, end), body: raw.slice(end) }
}

const headerValue = (head: string, name: string): string | undefined =>
  new RegExp(`^${name}:[ \\t]*(.*)$`, "im").exec(head)?.[1]?.trim()

const missingHeader = (head: string, name: string, value: string): Array<string> =>
  headerValue(head, name) === undefined ? [`${name}: ${value}`] : []

const withoutBcc = (raw: string): string => {
  const { head, body } = splitMessage(raw)
  return head.replace(bccHeader, "") + body
}

const newMessageId = (email: string): string =>
  `<${randomUUID()}@${email.split("@")[1] ?? "mail.gmail.com"}>`

const addressesOf = (address: Address): Array<string> => {
  if (address.group !== undefined) return address.group.map((member) => member.address)

  return [address.address]
}

const crlf = "\r\n"
const bccHeader = /^Bcc:.*(?:\r\n[ \t].*)*(?:\r\n|$)/gim
