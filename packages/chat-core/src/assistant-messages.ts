import type { AttachmentRef, FileMetadata } from "@codevisor/api"
import type { OpenAssistantText } from "@codevisor/db"

import type { EventWrites } from "./chat-writes.js"
import { markdownFileReferences } from "./markdown-references.js"

export const ATTACHMENT_URL_ORIGIN = "https://attachments.codevisor.invalid/"

const referencePattern = /https:\/\/attachments\.codevisor\.invalid\/([A-Za-z0-9._-]+)/g

const referencedAttachmentIds = (markdown: string): ReadonlyArray<string> => [
  ...new Set([...markdown.matchAll(referencePattern)].map((match) => match[1]!))
]

export interface TextRewrite {
  readonly text: OpenAssistantText
  readonly source: string
  readonly markdown: string
  readonly attachments: ReadonlyArray<AttachmentRef>
}

export const writeTextRewrites = (
  writes: EventWrites,
  serverId: string,
  sessionId: string,
  rewrites: ReadonlyArray<TextRewrite>
): void => {
  for (const { text, source, markdown, attachments } of rewrites) {
    const current = writes.read(writes.db.readAssistantText(text.itemId, text.entryKey))
    if (current !== source) continue
    writes.append("session.output", sessionId, {
      sessionUpdate: "assistant_text_rewritten",
      itemId: text.itemId,
      entryKey: text.entryKey,
      markdown,
      attachments: attachments.filter((file) => markdown.includes(file.fileId)),
      serverId
    })
  }
}

export const closedTexts = (
  before: ReadonlyArray<OpenAssistantText>,
  after: ReadonlyArray<OpenAssistantText>
): ReadonlyArray<OpenAssistantText> =>
  before.filter((text) => !after.some((open) => sameText(open, text)))

export const finalizeAssistantMessage = (
  writes: EventWrites,
  serverId: string,
  sessionId: string
): boolean => {
  const page = writes.read(writes.db.getTranscriptPage(sessionId, undefined, 8))
  const item = [...page.items]
    .toReversed()
    .find((candidate) => candidate.role === "assistant" && candidate.isGenerating)
  if (item === undefined) return false
  const references = markdownFileReferences(item.text)
  const ids = references.flatMap(({ target }) => referencedAttachmentIds(target))
  const attachments: Array<AttachmentRef> = [...(item.attachments ?? [])]
  for (const id of ids) {
    if (attachments.some((file) => file.fileId === id)) continue
    const metadata = writes.read(writes.db.getFileMetadata(id))
    if (metadata === undefined) continue
    attachments.push(attachmentRef(metadata))
  }
  if (attachments.length === 0) return false
  writes.append("session.output", sessionId, {
    sessionUpdate: "assistant_message_finalized",
    markdown: item.text,
    ...(item.messageId === undefined ? {} : { messageId: item.messageId }),
    attachments,
    serverId
  })
  return true
}

const sameText = (left: OpenAssistantText, right: OpenAssistantText): boolean =>
  left.itemId === right.itemId && left.entryKey === right.entryKey

export const attachmentRef = (file: FileMetadata): AttachmentRef => ({
  fileId: file.id,
  name: file.name,
  mimeType: file.mimeType,
  sizeBytes: file.sizeBytes,
  kind: file.kind
})
