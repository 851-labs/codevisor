import type { AttachmentRef } from "@codevisor/api"
import type { OpenAssistantText } from "@codevisor/db"

import { writeEventsTogether, type EventWrites } from "../event-writes.js"
import { run, type CodevisorServerServices, type EventFanout } from "../server-context.js"
import { attachmentRef, captureAssistantFile } from "./assistant-files.js"
import { capturablePath } from "./capture-scope.js"
import {
  localArtifactPath,
  markdownFileReferences,
  shouldCaptureFile
} from "./markdown-artifacts.js"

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

export const prepareTextRewrites = async (
  services: CodevisorServerServices,
  sessionId: string,
  texts: ReadonlyArray<OpenAssistantText>
): Promise<ReadonlyArray<TextRewrite>> => {
  if (texts.length === 0) return []

  const { cwd } = await run(services.db.getSessionSummary(sessionId))
  const rewrites: Array<TextRewrite> = []
  for (const text of texts) {
    const source = await run(services.db.readAssistantText(text.itemId, text.entryKey))
    const existing = await itemAttachments(services, sessionId, text.itemId)
    const captured = await captureMarkdownFiles(services, source, cwd, existing)
    if (captured.markdown === source) continue
    rewrites.push({ text, source, ...captured })
  }
  return rewrites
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

export const captureAssistantTexts = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  texts: ReadonlyArray<OpenAssistantText>
): Promise<void> => {
  const rewrites = await prepareTextRewrites(services, sessionId, texts).catch((cause: unknown) => {
    console.error(
      `Could not capture assistant files for ${sessionId}: ${cause instanceof Error ? cause.message : String(cause)}`
    )
    return []
  })
  await writeEventsTogether(services.db, fanout, (writes) => {
    writeTextRewrites(writes, serverId, sessionId, rewrites)
    writes.read(writes.db.clearTextCaptures(texts))
  })
}

export const captureLeftoverTexts = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string
): Promise<void> => {
  const pending = await run(services.db.listPendingTextCaptures)
  const bySession = Map.groupBy(pending, (text) => text.sessionId)
  for (const [sessionId, texts] of bySession) {
    await captureAssistantTexts(services, fanout, serverId, sessionId, texts)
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

const itemAttachments = async (
  services: CodevisorServerServices,
  sessionId: string,
  itemId: string
): Promise<ReadonlyArray<AttachmentRef>> => {
  const page = await run(services.db.getTranscriptPage(sessionId, undefined, 8))
  return page.items.find((item) => item.id === itemId)?.attachments ?? []
}

const sameText = (left: OpenAssistantText, right: OpenAssistantText): boolean =>
  left.itemId === right.itemId && left.entryKey === right.entryKey

export interface CapturedMarkdown {
  readonly markdown: string
  readonly attachments: ReadonlyArray<AttachmentRef>
}

export const captureMarkdownFiles = async (
  services: CodevisorServerServices,
  source: string,
  cwd: string | undefined,
  existing: ReadonlyArray<AttachmentRef>
): Promise<CapturedMarkdown> => {
  const attachments = [...existing]
  let markdown = source
  for (const reference of [...markdownFileReferences(source)].toReversed()) {
    if (!shouldCaptureFile(reference)) continue
    const target = localArtifactPath(reference.target, cwd)
    if (target === undefined) continue
    const path = await capturablePath(target, cwd)
    if (path === undefined) continue
    try {
      const file = await captureAssistantFile(services, { path }, attachments)
      if (!attachments.some((candidate) => candidate.fileId === file.fileId)) attachments.push(file)
      markdown =
        markdown.slice(0, reference.start) +
        ATTACHMENT_URL_ORIGIN +
        file.fileId +
        (reference.embedded ? "" : "?name=" + encodeURIComponent(file.name)) +
        markdown.slice(reference.end)
    } catch (cause) {
      console.error(
        `Could not preserve assistant file ${path}: ${cause instanceof Error ? cause.message : String(cause)}`
      )
    }
  }
  return { markdown, attachments }
}
