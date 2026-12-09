import type { Attachment, AttachmentContent, GmailApi, GmailMessage } from "./gmail-api.js"
import { withinGmailLimits } from "./gmail-attachment-limits.js"
import type { OutgoingFile } from "./gmail-compose.js"
import type { GmailFiles } from "./gmail-files.js"
import { GmailToolError } from "./gmail-labels.js"

export interface AttachmentView {
  [key: string]: unknown
  id: string
  filename: string
  mimeType: string
  size: number
  inline?: true
}

export interface AttachmentChanges {
  attachments: ReadonlyArray<string>
  removeAttachments: ReadonlyArray<string>
}

export interface CarriedAttachments {
  message: GmailMessage
  attachments: ReadonlyArray<Attachment>
}

export const attachmentView = ({ inline, ...attachment }: Attachment): AttachmentView =>
  inline ? { ...attachment, inline } : attachment

export const filesOf = (message: GmailMessage): Array<Attachment> =>
  message.attachments.filter((attachment) => !attachment.inline)

export const everyAttachmentOf = (message: GmailMessage): CarriedAttachments => ({
  message,
  attachments: message.attachments
})

export const filesToForward = (message: GmailMessage): CarriedAttachments => ({
  message,
  attachments: filesOf(message)
})

export const pickAttachments = (
  attachments: ReadonlyArray<Attachment>,
  wanted: ReadonlyArray<string>
): Array<Attachment> => {
  const unknown = wanted.find((entry) => !attachments.some((item) => matches(item, entry)))
  if (unknown !== undefined) throw new GmailToolError(noSuchAttachment(unknown, attachments))

  return attachments.filter((attachment) => wanted.some((entry) => matches(attachment, entry)))
}

export const outgoingFiles = async (
  api: GmailApi,
  files: GmailFiles,
  carried: CarriedAttachments | undefined,
  changes: AttachmentChanges
): Promise<ReadonlyArray<OutgoingFile>> => {
  const kept = await carriedFiles(api, carried, changes.removeAttachments)
  const added = await Promise.all(changes.attachments.map((path) => files.read(path)))
  return withinGmailLimits([...kept, ...added])
}

const carriedFiles = async (
  api: GmailApi,
  carried: CarriedAttachments | undefined,
  removed: ReadonlyArray<string>
): Promise<Array<OutgoingFile>> => {
  if (carried === undefined) return []

  const dropped = pickAttachments(carried.message.attachments, removed)
  const kept = carried.attachments.filter((attachment) => !dropped.includes(attachment))
  const contents = await api.attachments(
    carried.message.id,
    kept.map((attachment) => attachment.id)
  )
  return contents.map(outgoingFile)
}

const outgoingFile = ({ attachment, content }: AttachmentContent): OutgoingFile => ({
  filename: attachment.filename,
  mimeType: attachment.mimeType,
  content
})

const matches = (attachment: Attachment, entry: string): boolean =>
  attachment.id === entry || attachment.filename === entry

const noSuchAttachment = (entry: string, attachments: ReadonlyArray<Attachment>): string => {
  if (attachments.length === 0) return `No attachment ${entry}: the message has no attachments.`

  const listed = attachments.map((attachment) => `${attachment.filename} (${attachment.id})`)
  return `No attachment ${entry}. The message has ${listed.join(", ")}.`
}
