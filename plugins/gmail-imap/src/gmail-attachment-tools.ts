import type { Attachment, GmailMessage } from "./gmail-api.js"
import { attachmentView, filesOf, pickAttachments } from "./gmail-attachments.js"
import { GmailToolError } from "./gmail-labels.js"
import { saveAttachmentsArguments } from "./gmail-tool-arguments.js"
import type { ToolRunner } from "./gmail-tool-runner.js"

export const saveAttachments: ToolRunner = async (args, { api, files }) => {
  const { messageId, attachmentIds } = saveAttachmentsArguments.parse(args)
  const message = await api.message(messageId, "metadata")
  const chosen = chosenAttachments(message, attachmentIds)
  const contents = await api.attachments(
    messageId,
    chosen.map((attachment) => attachment.id)
  )
  const saved = []
  for (const { attachment, content } of contents)
    saved.push({
      ...attachmentView(attachment),
      size: content.byteLength,
      path: await files.save(messageId, attachment, content)
    })
  return { messageId, attachments: saved }
}

const chosenAttachments = (
  message: GmailMessage,
  attachmentIds: ReadonlyArray<string> | undefined
): Array<Attachment> => {
  if (attachmentIds !== undefined) return pickAttachments(message.attachments, attachmentIds)

  const files = filesOf(message)
  if (files.length === 0) throw new GmailToolError(noFiles(message))

  return files
}

const noFiles = (message: GmailMessage): string => {
  if (message.attachments.length === 0) return `Message ${message.id} has no attachments.`

  return `Message ${message.id} has only inline images. Name them in attachmentIds to save them.`
}
