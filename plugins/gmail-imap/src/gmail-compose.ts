import MailComposer, { type Options as MailOptions } from "nodemailer/lib/mail-composer"

import type { Outgoing } from "./gmail-api.js"

export interface OutgoingFile {
  filename: string
  mimeType: string
  content: Buffer
}

export interface MessageFields {
  from: string
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  inReplyTo: string
  references: string
  threadId: string | undefined
  attachments: ReadonlyArray<OutgoingFile>
}

export const composeMessage = async (fields: MessageFields): Promise<Outgoing> => {
  const root = new MailComposer(mailOptions(fields)).compile()
  root.keepBcc = true
  root.hostname = messageIdHost
  return { raw: (await root.build()).toString("base64url"), threadId: fields.threadId }
}

const mailOptions = (fields: MessageFields): MailOptions => ({
  from: present(singleLine(fields.from)),
  to: present(singleLine(fields.to)),
  cc: present(singleLine(fields.cc)),
  bcc: present(singleLine(fields.bcc)),
  subject: singleLine(fields.subject),
  inReplyTo: present(singleLine(fields.inReplyTo)),
  references: present(singleLine(fields.references)),
  text: fields.body,
  attachments: fields.attachments.map((file) => ({
    filename: file.filename,
    content: file.content,
    contentType: file.mimeType,
    contentDisposition: "attachment"
  })),
  newline: "win"
})

const present = (value: string): string | undefined => (value === "" ? undefined : value)

const singleLine = (value: string): string => value.replace(lineBreaks, " ").trim()

const lineBreaks = /[\r\n]+/g
const messageIdHost = "mail.gmail.com"
