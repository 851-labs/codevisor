import type { GmailMessage, Outgoing } from "@codevisor/plugin-gmail/gmail-api"

import { deleteDraft, storedDraft } from "./gmail-imap-drafts.js"
import { sentCopy } from "./gmail-imap-lookup.js"
import { deliverable, messageIdOf, preparedMessage } from "./gmail-imap-outgoing.js"
import type { ImapSession } from "./gmail-imap-session.js"
import type { SendMail } from "./gmail-imap-smtp.js"

export interface Sender {
  session: ImapSession
  sendMail: SendMail
  email: string
  pause: (ms: number) => Promise<void>
}

export const sendOutgoing = async (sender: Sender, outgoing: Outgoing): Promise<GmailMessage> => {
  const prepared = preparedMessage(outgoing, sender.email)
  await sender.sendMail(await deliverable(prepared.raw, sender.email))
  return sentMessage(sender, prepared.messageId, outgoing.threadId)
}

export const sendStoredDraft = async (sender: Sender, id: string): Promise<GmailMessage> => {
  const draft = await storedDraft(sender.session, id)
  await sender.sendMail(await deliverable(draft.raw, sender.email))
  await deleteDraft(sender.session, draft.uid)
  return sentMessage(sender, messageIdOf(draft.raw) ?? "", draft.message.threadId)
}

const sentMessage = async (
  sender: Sender,
  messageId: string,
  threadId: string | undefined
): Promise<GmailMessage> => {
  for (let attempt = 0; attempt < sentLookupAttempts; attempt += 1) {
    const found = await sentCopy(sender.session, messageId)
    if (found !== undefined) return found

    await sender.pause(sentLookupDelayMs)
  }
  return unfiledMessage(threadId)
}

const unfiledMessage = (threadId: string | undefined): GmailMessage => ({
  id: "",
  threadId: threadId ?? "",
  labelIds: ["SENT"],
  snippet: "",
  internalDate: String(Date.now()),
  payload: {}
})

const sentLookupAttempts = 5
const sentLookupDelayMs = 1_000
