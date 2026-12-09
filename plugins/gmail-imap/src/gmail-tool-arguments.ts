import { z } from "zod"

import { maxSearchResults } from "./gmail-tool-catalog.js"

export const confirmationRequired = (tool: string): string =>
  `${tool} requires confirm: true. Show the user the exact recipients, subject, body and attachments, and get their explicit approval first.`

export const draftAttachmentsUnchanged =
  "send can't change a draft's attachments. Change them with update_draft, then send the draft."

const id = z.string().min(1)

const ids = z.array(id).default([])
const optionalText = z.string().optional()

const recipients = {
  from: optionalText,
  to: optionalText,
  cc: optionalText,
  bcc: optionalText,
  subject: optionalText
}

const attachmentChanges = {
  attachments: z.array(z.string().min(1)).default([]),
  removeAttachments: ids
}

const hasTarget = (value: { messageIds: Array<string>; threadIds: Array<string> }): boolean =>
  value.messageIds.length + value.threadIds.length > 0

const targetShape = { messageIds: ids, threadIds: ids }

export const searchArguments = z.object({
  query: z.string(),
  maxResults: z.number().int().min(1).max(maxSearchResults).default(10),
  pageToken: id.optional()
})

export const messageArguments = z.object({ messageId: id })

export const saveAttachmentsArguments = z.object({
  messageId: id,
  attachmentIds: z.array(id).optional()
})

export const threadArguments = z.object({ threadId: id })

export const createDraftArguments = z
  .object({
    ...recipients,
    body: z.string(),
    inReplyToMessageId: id.optional(),
    forwardMessageId: id.optional(),
    replyAll: z.boolean().default(false),
    ...attachmentChanges
  })
  .refine(
    (value) => value.inReplyToMessageId === undefined || value.forwardMessageId === undefined,
    "Give inReplyToMessageId or forwardMessageId, not both."
  )
  .refine(
    (value) => value.forwardMessageId !== undefined || value.removeAttachments.length === 0,
    "removeAttachments only applies with forwardMessageId."
  )

export const updateDraftArguments = z.object({
  draftId: id,
  ...recipients,
  body: optionalText,
  ...attachmentChanges
})

export const sendArguments = z.union([
  z.object({ draftId: id }),
  z.object({
    ...recipients,
    to: z.string().min(1),
    subject: z.string(),
    body: z.string(),
    attachments: attachmentChanges.attachments
  })
])

export const replyArguments = z.object({
  messageId: id,
  body: z.string(),
  replyAll: z.boolean().default(false),
  from: optionalText,
  cc: optionalText,
  attachments: attachmentChanges.attachments
})

export const forwardArguments = z.object({
  messageId: id,
  ...recipients,
  to: z.string().min(1),
  body: z.string().default(""),
  ...attachmentChanges
})

export const targetArguments = z
  .object(targetShape)
  .refine(hasTarget, "Give at least one message id or thread id.")

export const labelArguments = z
  .object({ ...targetShape, add: ids, remove: ids })
  .refine(hasTarget, "Give at least one message id or thread id.")
  .refine(
    (value) => value.add.length + value.remove.length > 0,
    "Give at least one label to add or remove."
  )

const labelFields = {
  color: z.object({ backgroundColor: z.string().min(1), textColor: z.string().min(1) }).optional(),
  labelListVisibility: z.enum(["labelShow", "labelShowIfUnread", "labelHide"]).optional(),
  messageListVisibility: z.enum(["show", "hide"]).optional()
}

const hasLabelChange = (value: Record<string, unknown>): boolean =>
  Object.entries(value).some(([key, field]) => key !== "label" && field !== undefined)

export const createLabelArguments = z.object({ name: z.string().trim().min(1), ...labelFields })

export const updateLabelArguments = z
  .object({ label: id, name: z.string().trim().min(1).optional(), ...labelFields })
  .refine(hasLabelChange, "Give a new name, color or visibility.")

export const deleteLabelArguments = z.object({ label: id })
