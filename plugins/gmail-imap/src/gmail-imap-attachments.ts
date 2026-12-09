import { buffer } from "node:stream/consumers"

import type { ImapFlow } from "imapflow"

import type { Attachment, AttachmentContent } from "./gmail-api.js"
import { newestFirst } from "./gmail-imap-fetch.js"
import { imapIdOf, notFoundError } from "./gmail-imap-ids.js"
import type { ImapSession } from "./gmail-imap-session.js"
import { attachmentsOf } from "./gmail-imap-structure.js"
import { GmailToolError } from "./gmail-labels.js"

export const attachmentContents = (
  session: ImapSession,
  messageId: string,
  attachmentIds: ReadonlyArray<string>
): Promise<Array<AttachmentContent>> =>
  session.inMailbox("all", async (flow) => {
    if (attachmentIds.length === 0) return []

    const uid = await messageUid(flow, messageId)
    const attachments = await attachmentsAt(flow, uid)
    const wanted = attachmentIds.map((id) => attachmentWithId(attachments, id, messageId))
    const contents: Array<AttachmentContent> = []
    for (const attachment of wanted) contents.push(await downloaded(flow, uid, attachment))
    return contents
  })

const messageUid = async (flow: ImapFlow, messageId: string): Promise<number> => {
  const [uid] = await newestFirst(flow, { emailId: imapIdOf(messageId, "message") })
  if (uid === undefined) throw notFoundError("message", messageId)

  return uid
}

const attachmentsAt = async (flow: ImapFlow, uid: number): Promise<Array<Attachment>> => {
  const fetched = await flow.fetchOne(String(uid), { bodyStructure: true }, { uid: true })
  return fetched === false ? [] : attachmentsOf(fetched.bodyStructure)
}

const attachmentWithId = (
  attachments: ReadonlyArray<Attachment>,
  id: string,
  messageId: string
): Attachment => {
  const found = attachments.find((attachment) => attachment.id === id)
  if (found === undefined) throw new GmailToolError(`Message ${messageId} has no attachment ${id}.`)

  return found
}

const downloaded = async (
  flow: ImapFlow,
  uid: number,
  attachment: Attachment
): Promise<AttachmentContent> => {
  const download = await flow.download(String(uid), attachment.id, { uid: true, decodeText: false })
  if (download.content === undefined) throw new GmailToolError(`${attachment.filename} is gone.`)

  return { attachment, content: await buffer(download.content) }
}
