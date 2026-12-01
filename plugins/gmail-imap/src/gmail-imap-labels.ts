import type { GmailLabel, LabelChange } from "@codevisor/plugin-gmail/gmail-api"

export interface ImapLabelChange {
  addLabels: Array<string>
  removeLabels: Array<string>
  markRead: boolean
  markUnread: boolean
}

export const unreadLabel = "UNREAD"

export const systemLabels: ReadonlyArray<GmailLabel> = [
  "INBOX",
  "UNREAD",
  "STARRED",
  "IMPORTANT",
  "SENT",
  "DRAFT",
  "SPAM",
  "TRASH"
].map((id) => ({ id, name: id, type: "system" }))

export const labelIdsOf = (
  labels: ReadonlySet<string>,
  flags: ReadonlySet<string>
): Array<string> => {
  const ids = [...labels].map(labelIdOf)
  if (!flags.has("\\Seen")) ids.push(unreadLabel)
  if (flags.has("\\Flagged")) ids.push("STARRED")
  return [...new Set(ids)]
}

export const imapLabelChange = (change: LabelChange): ImapLabelChange => ({
  addLabels: change.add.filter(isLabel).map(imapLabelOf),
  removeLabels: change.remove.filter(isLabel).map(imapLabelOf),
  markRead: change.remove.includes(unreadLabel),
  markUnread: change.add.includes(unreadLabel)
})

const labelIdOf = (label: string): string => systemLabelIds[label] ?? label

const imapLabelOf = (id: string): string => imapSystemLabels[id] ?? id

const isLabel = (id: string): boolean => id !== unreadLabel

const imapSystemLabels: Readonly<Record<string, string>> = {
  INBOX: "\\Inbox",
  STARRED: "\\Starred",
  IMPORTANT: "\\Important",
  SENT: "\\Sent",
  DRAFT: "\\Draft",
  SPAM: "\\Spam",
  TRASH: "\\Trash"
}

const systemLabelIds: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(imapSystemLabels).map(([id, label]) => [label, id])
)
