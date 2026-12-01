import type { GmailDraft, GmailMessage, Outgoing } from "@codevisor/plugin-gmail/gmail-api"
import type { ImapFlow } from "imapflow"

import { fetchMessages, newestFirst } from "./gmail-imap-fetch.js"
import { imapIdOf, notFoundError } from "./gmail-imap-ids.js"
import { preparedMessage } from "./gmail-imap-outgoing.js"
import type { ImapSession } from "./gmail-imap-session.js"

export interface StoredDraft {
  uid: number
  message: GmailMessage
  raw: string
}

export const draftFlags = ["\\Draft", "\\Seen"]

export const storeDraft = (
  session: ImapSession,
  email: string,
  outgoing: Outgoing
): Promise<GmailDraft> =>
  session.inMailbox("drafts", async (flow, path) => {
    const prepared = preparedMessage(outgoing, email)
    const appended = await flow.append(path, prepared.raw, draftFlags)
    const uid = appended === false ? undefined : appended.uid
    const message = (await fetchMessages(flow, uid === undefined ? [] : [uid], "full"))[0]
    if (message === undefined) throw notFoundError("draft", prepared.messageId)

    return { id: message.id, message }
  })

export const storedDraft = (session: ImapSession, id: string): Promise<StoredDraft> =>
  session.inMailbox("drafts", async (flow) => {
    const uid = await draftUid(flow, id)
    const [message] = await fetchMessages(flow, [uid], "full")
    const fetched = await flow.fetchOne(String(uid), { source: true }, { uid: true })
    if (message === undefined || fetched === false) throw notFoundError("draft", id)

    return { uid, message, raw: fetched.source?.toString("utf8") ?? "" }
  })

export const deleteDraft = (session: ImapSession, uid: number): Promise<void> =>
  session.inMailbox("drafts", async (flow) => {
    await flow.messageDelete(String(uid), { uid: true })
  })

const draftUid = async (flow: ImapFlow, id: string): Promise<number> => {
  const [uid] = await newestFirst(flow, { emailId: imapIdOf(id, "draft") })
  if (uid === undefined) throw notFoundError("draft", id)

  return uid
}
