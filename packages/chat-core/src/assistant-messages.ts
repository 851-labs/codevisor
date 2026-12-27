import type { AttachmentRef, FileMetadata } from "@codevisor/api"
import { Effect } from "effect"

import type { ChatWrites, OpenAssistantText } from "./chat-writes.js"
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
  writes: ChatWrites,
  serverId: string,
  rewrites: ReadonlyArray<TextRewrite>
) =>
  Effect.gen(function* () {
    for (const { text, source, markdown, attachments } of rewrites) {
      const current = yield* writes.assistantText(text.itemId, text.entryKey)
      if (current !== source) continue
      yield* writes.append("session.output", {
        sessionUpdate: "assistant_text_rewritten",
        itemId: text.itemId,
        entryKey: text.entryKey,
        markdown,
        attachments: attachments.filter((file) => markdown.includes(file.fileId)),
        serverId
      })
    }
  })

export const closedTexts = (
  before: ReadonlyArray<OpenAssistantText>,
  after: ReadonlyArray<OpenAssistantText>
): ReadonlyArray<OpenAssistantText> =>
  before.filter((text) => !after.some((open) => sameText(open, text)))

export const finalizeAssistantMessage = (writes: ChatWrites, serverId: string) =>
  Effect.gen(function* () {
    const items = yield* writes.recentTranscript(8)
    const item = [...items]
      .toReversed()
      .find((candidate) => candidate.role === "assistant" && candidate.isGenerating)
    if (item === undefined) return false
    let markdown = item.text
    const resource = item.textResource
    if (
      resource?.fields.some((field) => field.sizeBytes > new TextEncoder().encode(markdown).length)
    ) {
      const complete = yield* writes.assistantText(resource.itemId, resource.entryKey)
      if (complete === undefined) return false
      markdown = complete
    }
    const references = markdownFileReferences(markdown)
    const ids = references.flatMap(({ target }) => referencedAttachmentIds(target))
    const attachments: Array<AttachmentRef> = [...(item.attachments ?? [])]
    for (const id of ids) {
      if (attachments.some((file) => file.fileId === id)) continue
      const metadata = yield* writes.fileMetadata(id)
      if (metadata === undefined) continue
      attachments.push(attachmentRef(metadata))
    }
    if (attachments.length === 0) return false
    yield* writes.append("session.output", {
      sessionUpdate: "assistant_message_finalized",
      markdown,
      ...(item.messageId === undefined ? {} : { messageId: item.messageId }),
      attachments,
      serverId
    })
    return true
  })

const sameText = (left: OpenAssistantText, right: OpenAssistantText): boolean =>
  left.itemId === right.itemId && left.entryKey === right.entryKey

export const attachmentRef = (file: FileMetadata): AttachmentRef => ({
  fileId: file.id,
  name: file.name,
  mimeType: file.mimeType,
  sizeBytes: file.sizeBytes,
  kind: file.kind
})
