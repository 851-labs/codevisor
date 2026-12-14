import type { AttachmentRef } from "@codevisor/api"
import { ATTACHMENT_URL_ORIGIN, writeTextRewrites, type TextRewrite } from "@codevisor/chat-core"
import { markdownFileReferences } from "@codevisor/chat-core"
import type { OpenAssistantText } from "@codevisor/db"
import { Effect } from "effect"

import { run, type CodevisorServerServices, type EventFanout } from "../server-context.js"
import { captureAssistantFile } from "./assistant-files.js"
import { capturablePath } from "./capture-scope.js"
import { macChatStore } from "./mac-chat-store.js"
import { localArtifactPath, shouldCaptureFile } from "./markdown-artifacts.js"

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
  await macChatStore(services.db, fanout, sessionId).together((writes) =>
    Effect.tap(writeTextRewrites(writes, serverId, rewrites), () =>
      Effect.orDie(services.db.clearTextCaptures(texts))
    )
  )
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

const itemAttachments = async (
  services: CodevisorServerServices,
  sessionId: string,
  itemId: string
): Promise<ReadonlyArray<AttachmentRef>> => {
  const page = await run(services.db.getTranscriptPage(sessionId, undefined, 8))
  return page.items.find((item) => item.id === itemId)?.attachments ?? []
}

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
