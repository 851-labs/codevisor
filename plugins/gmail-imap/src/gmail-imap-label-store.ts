import type { GmailLabel, LabelChange, LabelFields } from "@codevisor/plugin-gmail/gmail-api"
import { GmailToolError } from "@codevisor/plugin-gmail/gmail-labels"
import type { ImapFlow, ListResponse } from "imapflow"

import { newestFirst } from "./gmail-imap-fetch.js"
import { imapIdOf } from "./gmail-imap-ids.js"
import { imapLabelChange, systemLabels } from "./gmail-imap-labels.js"
import type { ImapSession } from "./gmail-imap-session.js"

export const listLabels = (session: ImapSession): Promise<Array<GmailLabel>> =>
  session.withClient(async (flow) => [
    ...systemLabels,
    ...(await flow.list()).filter(isUserLabel).map((mailbox) => userLabel(mailbox.path))
  ])

export const createLabel = (session: ImapSession, fields: LabelFields): Promise<GmailLabel> =>
  session.withClient(async (flow) => {
    const name = requireNameOnly(fields) ?? ""
    await flow.mailboxCreate(name)
    return userLabel(name)
  })

export const renameLabel = (
  session: ImapSession,
  id: string,
  fields: LabelFields
): Promise<GmailLabel> =>
  session.withClient(async (flow) => {
    const name = requireNameOnly(fields)
    if (name === undefined) throw new GmailToolError(settingsUnavailable)

    await flow.mailboxRename(id, name)
    return userLabel(name)
  })

export const deleteLabel = (session: ImapSession, id: string): Promise<Record<string, never>> =>
  session.withClient(async (flow) => {
    await flow.mailboxDelete(id)
    return {}
  })

export const relabelMessages = (
  session: ImapSession,
  ids: ReadonlyArray<string>,
  change: LabelChange
): Promise<Record<string, never>> =>
  session.inMailbox("all", async (flow) => {
    const found = await Promise.all(
      ids.map((id) => newestFirst(flow, { emailId: imapIdOf(id, "message") }))
    )
    await applyChange(flow, found.flat(), change)
    return {}
  })

export const relabelThread = (
  session: ImapSession,
  id: string,
  change: LabelChange
): Promise<{ id: string; messages: [] }> =>
  session.inMailbox("all", async (flow) => {
    await applyChange(flow, await newestFirst(flow, { threadId: imapIdOf(id, "thread") }), change)
    return { id, messages: [] }
  })

export const settingsUnavailable =
  "Label colors and visibility can't be set through an app-password connection. Change them in Gmail's settings; this tool can only rename labels."

const applyChange = async (
  flow: ImapFlow,
  uids: ReadonlyArray<number>,
  change: LabelChange
): Promise<void> => {
  if (uids.length === 0) return

  const range = uids.join(",")
  const imap = imapLabelChange(change)
  const labels = { uid: true, useLabels: true }
  if (imap.addLabels.length > 0) await flow.messageFlagsAdd(range, imap.addLabels, labels)
  if (imap.removeLabels.length > 0) await flow.messageFlagsRemove(range, imap.removeLabels, labels)
  if (imap.markRead) await flow.messageFlagsAdd(range, [seen], { uid: true })
  if (imap.markUnread) await flow.messageFlagsRemove(range, [seen], { uid: true })
}

const requireNameOnly = (fields: LabelFields): string | undefined => {
  if (hasSettings(fields)) throw new GmailToolError(settingsUnavailable)

  return fields.name
}

const hasSettings = (fields: LabelFields): boolean =>
  fields.color !== undefined ||
  fields.labelListVisibility !== undefined ||
  fields.messageListVisibility !== undefined

const isUserLabel = (mailbox: ListResponse): boolean =>
  mailbox.path !== "INBOX" && mailbox.specialUse === undefined && !mailbox.flags.has("\\Noselect")

const userLabel = (name: string): GmailLabel => ({ id: name, name, type: "user" })

const seen = "\\Seen"
