import type { GmailApi } from "./gmail-api.js"
import type { GmailImapAccount } from "./gmail-imap-account.js"
import { attachmentContents } from "./gmail-imap-attachments.js"
import { deleteDraft, storeDraft, storedDraft } from "./gmail-imap-drafts.js"
import {
  createLabel,
  deleteLabel,
  listLabels,
  relabelMessages,
  relabelThread,
  renameLabel
} from "./gmail-imap-label-store.js"
import { messageById, threadById } from "./gmail-imap-lookup.js"
import { listMessages, listThreads, type MessageCache } from "./gmail-imap-search.js"
import { sendOutgoing, sendStoredDraft, type Sender } from "./gmail-imap-sending.js"
import type { ImapSession } from "./gmail-imap-session.js"
import type { SendMail } from "./gmail-imap-smtp.js"

export interface GmailImapConnection {
  account: GmailImapAccount
  session: ImapSession
  sendMail: SendMail
  pause: (ms: number) => Promise<void>
}

export const gmailImapApi = (connection: GmailImapConnection): GmailApi => {
  const { account, session } = connection
  const cache: MessageCache = new Map()
  const sender: Sender = {
    session,
    sendMail: connection.sendMail,
    email: account.email,
    pause: connection.pause
  }

  return {
    listMessages: (page) => listMessages(session, cache, page),
    listThreads: (page) => listThreads(session, page),
    message: (id, format) => messageById(session, cache, id, format),
    attachments: (messageId, attachmentIds) =>
      attachmentContents(session, messageId, attachmentIds),
    thread: (id, format) => threadById(session, id, format),
    labels: () => listLabels(session),
    createLabel: (fields) => createLabel(session, fields),
    updateLabel: (id, fields) => renameLabel(session, id, fields),
    deleteLabel: (id) => deleteLabel(session, id),
    sendAs: async () => [
      { sendAsEmail: account.email, displayName: "", isPrimary: true, isDefault: true }
    ],
    draft: async (id) => {
      const { message } = await storedDraft(session, id)
      return { id: message.id, message }
    },
    createDraft: (outgoing) => storeDraft(session, account.email, outgoing),
    updateDraft: async (id, outgoing) => {
      const previous = await storedDraft(session, id)
      const replacement = await storeDraft(session, account.email, outgoing)
      await deleteDraft(session, previous.uid)
      return replacement
    },
    sendDraft: (id) => sendStoredDraft(sender, id),
    send: (outgoing) => sendOutgoing(sender, outgoing),
    modifyMessages: (ids, change) => relabelMessages(session, ids, change),
    modifyThread: (id, change) => relabelThread(session, id, change)
  }
}
