import type { GmailApi, GmailDraft } from "./gmail-api.js"
import {
  type AttachmentChanges,
  everyAttachmentOf,
  filesToForward,
  outgoingFiles
} from "./gmail-attachments.js"
import { composeMessage, type MessageFields } from "./gmail-compose.js"
import {
  type Attached,
  forwardFields,
  newMessageFields,
  replyFields,
  updatedDraftFields,
  type NewMessage
} from "./gmail-composition.js"
import {
  archiveChange,
  GmailToolError,
  modifyTargets,
  readChange,
  resolveLabels,
  unreadChange
} from "./gmail-labels.js"
import { fromHeader, replySendAs, requestedFrom, sendAsAddresses } from "./gmail-send-as.js"
import {
  confirmationRequired,
  createDraftArguments,
  draftAttachmentsUnchanged,
  forwardArguments,
  labelArguments,
  replyArguments,
  sendArguments,
  targetArguments,
  updateDraftArguments
} from "./gmail-tool-arguments.js"
import type { ToolContext, ToolRunner } from "./gmail-tool-runner.js"

export const createDraft: ToolRunner = async (args, context) => {
  const fields = await draftFields(createDraftArguments.parse(args), context)
  return draftResult(await context.api.createDraft(await composeMessage(fields)), fields)
}

export const updateDraft: ToolRunner = async (args, { api, files }) => {
  const { draftId, from, attachments, removeAttachments, ...changes } =
    updateDraftArguments.parse(args)
  const existing = await api.draft(draftId)
  const sender = await requestedFrom(api, from)
  const attached = await outgoingFiles(api, files, everyAttachmentOf(existing.message), {
    attachments,
    removeAttachments
  })
  const fields = updatedDraftFields(existing.message, { ...changes, from: sender }, attached)
  return draftResult(await api.updateDraft(draftId, await composeMessage(fields)), fields)
}

export const send: ToolRunner = async (args, context) => {
  requireConfirmation("send", args)
  if (args.draftId !== undefined && args.attachments !== undefined)
    throw new GmailToolError(draftAttachmentsUnchanged)

  const sent = await sendMessage(context, sendArguments.parse(args))
  return { messageId: sent.id, threadId: sent.threadId }
}

export const reply: ToolRunner = async (args, context) => {
  requireConfirmation("reply", args)
  const { attachments, ...request } = replyArguments.parse(args)
  const fields = await replyFieldsFor(request, context, await addedFiles(context, attachments))
  const sent = await context.api.send(await composeMessage(fields))
  return { messageId: sent.id, threadId: sent.threadId, ...addressed(fields) }
}

export const forward: ToolRunner = async (args, context) => {
  requireConfirmation("forward", args)
  const fields = await forwardFieldsFor(forwardArguments.parse(args), context)
  const sent = await context.api.send(await composeMessage(fields))
  return { messageId: sent.id, threadId: sent.threadId, ...addressed(fields) }
}

export const archive: ToolRunner = async (args, { api }) =>
  modifyTargets(api, targetArguments.parse(args), archiveChange)

export const markRead: ToolRunner = async (args, { api }) =>
  modifyTargets(api, targetArguments.parse(args), readChange)

export const markUnread: ToolRunner = async (args, { api }) =>
  modifyTargets(api, targetArguments.parse(args), unreadChange)

export const modifyLabels: ToolRunner = async (args, { api }) => {
  const { add, remove, ...targets } = labelArguments.parse(args)
  return modifyTargets(api, targets, await resolveLabels(api, { add, remove }))
}

interface NewMessageRequest extends NewMessage {
  from?: string | undefined
}

interface DraftRequest extends NewMessageRequest, AttachmentChanges {
  inReplyToMessageId?: string | undefined
  forwardMessageId?: string | undefined
  replyAll: boolean
}

interface ReplyRequest extends NewMessageRequest {
  messageId: string
  replyAll: boolean
}

interface ForwardRequest extends NewMessageRequest, AttachmentChanges {
  messageId: string
}

interface NewMessageWithFiles extends NewMessageRequest {
  attachments: ReadonlyArray<string>
}

const draftFields = async (
  { inReplyToMessageId, forwardMessageId, replyAll, ...request }: DraftRequest,
  context: ToolContext
): Promise<MessageFields> => {
  if (forwardMessageId !== undefined)
    return forwardFieldsFor({ ...request, messageId: forwardMessageId }, context)

  const { attachments, ...input } = request
  const attached = await addedFiles(context, attachments)
  if (inReplyToMessageId === undefined) return newFieldsFor(context.api, input, attached)

  return replyFieldsFor({ ...input, messageId: inReplyToMessageId, replyAll }, context, attached)
}

const newFieldsFor = async (
  api: GmailApi,
  { from, ...input }: NewMessageRequest,
  attached: Attached
): Promise<MessageFields> => newMessageFields(input, await requestedFrom(api, from), attached)

const replyFieldsFor = async (
  { messageId, replyAll, from, ...input }: ReplyRequest,
  { api }: ToolContext,
  attached: Attached
): Promise<MessageFields> => {
  const [original, addresses] = await Promise.all([
    api.message(messageId, "metadata"),
    sendAsAddresses(api)
  ])
  const sender = replySendAs(addresses, original, from)
  const options = {
    replyAll,
    me: addresses.map((address) => address.email),
    from: fromHeader(addresses, sender)
  }
  return replyFields(original, input, options, attached)
}

const forwardFieldsFor = async (
  { messageId, from, attachments, removeAttachments, ...input }: ForwardRequest,
  { api, files }: ToolContext
): Promise<MessageFields> => {
  const [original, addresses] = await Promise.all([
    api.message(messageId, "full"),
    sendAsAddresses(api)
  ])
  const sender = fromHeader(addresses, replySendAs(addresses, original, from))
  const attached = await outgoingFiles(api, files, filesToForward(original), {
    attachments,
    removeAttachments
  })
  return forwardFields(original, input, sender, attached)
}

const addedFiles = (context: ToolContext, attachments: ReadonlyArray<string>): Promise<Attached> =>
  outgoingFiles(context.api, context.files, undefined, { attachments, removeAttachments: [] })

const sendMessage = async (
  context: ToolContext,
  input: { draftId: string } | NewMessageWithFiles
) => {
  if ("draftId" in input) return context.api.sendDraft(input.draftId)

  const { attachments, ...message } = input
  const attached = await addedFiles(context, attachments)
  return context.api.send(await composeMessage(await newFieldsFor(context.api, message, attached)))
}

const requireConfirmation = (tool: string, args: Record<string, unknown>): void => {
  if (args.confirm !== true) throw new GmailToolError(confirmationRequired(tool))
}

const draftResult = (draft: GmailDraft, fields: MessageFields): Record<string, unknown> => ({
  draftId: draft.id,
  messageId: draft.message.id,
  threadId: draft.message.threadId,
  ...addressed(fields)
})

const addressed = (fields: MessageFields): Record<string, unknown> => ({
  ...Object.fromEntries(
    Object.entries({
      from: fields.from,
      to: fields.to,
      cc: fields.cc,
      bcc: fields.bcc,
      subject: fields.subject
    }).filter(([, value]) => value !== "")
  ),
  ...attachedNames(fields)
})

const attachedNames = (fields: MessageFields): { attachments?: Array<string> } => {
  if (fields.attachments.length === 0) return {}

  return { attachments: fields.attachments.map((file) => file.filename) }
}
