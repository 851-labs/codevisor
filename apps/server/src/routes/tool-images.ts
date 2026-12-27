import { createHash } from "node:crypto"

import type { RuntimeEvent } from "@codevisor/agent-runtime"
import type { AttachmentRef } from "@codevisor/api"
import { attachmentRef, replaceImages, type InlineImage } from "@codevisor/chat-core"

import { run, type CodevisorServerServices } from "../server-context.js"
export { toolImageCandidates } from "@codevisor/chat-core"
import { captureAssistantFile } from "./assistant-files.js"

const imageFileId = (event: RuntimeEvent, toolCallId: unknown, image: InlineImage): string =>
  "tool-image-" +
  createHash("sha256")
    .update(JSON.stringify([event.subjectId, toolCallId, image.data]))
    .digest("hex")

const imageName = (image: InlineImage): string =>
  `Tool image.${image.mimeType.slice("image/".length).split(/[+;]/)[0]}`

export const persistToolImages = async (
  services: CodevisorServerServices,
  event: RuntimeEvent,
  payload: Readonly<Record<string, unknown>>,
  candidates: ReadonlyMap<object, InlineImage>
): Promise<RuntimeEvent> => {
  const saved = new Map<object, AttachmentRef>()
  for (const [node, image] of candidates) {
    try {
      const fileId = imageFileId(event, payload.toolCallId, image)
      const existing = await run(services.db.getFileMetadata(fileId))
      let attachment: AttachmentRef
      if (existing === undefined) {
        attachment = await captureAssistantFile(
          services,
          {
            data: Buffer.from(image.data, "base64"),
            name: imageName(image),
            mimeType: image.mimeType
          },
          [],
          fileId
        )
      } else {
        attachment = attachmentRef(existing)
      }
      saved.set(node, attachment)
    } catch (cause) {
      console.error("Could not preserve tool image:", cause)
    }
  }
  if (saved.size === 0) return event
  return {
    ...event,
    payload: {
      ...payload,
      rawOutput: replaceImages(payload.rawOutput, saved),
      content: replaceImages(payload.content, saved),
      toolImages: [...saved.values()]
    }
  }
}
