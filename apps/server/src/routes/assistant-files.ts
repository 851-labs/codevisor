import { randomUUID } from "node:crypto"
import { basename } from "node:path"

import type { AttachmentRef } from "@codevisor/api"
import { attachmentRef } from "@codevisor/chat-core"
import { mediaSizeIfShown } from "@codevisor/files"
import { filesystemMimeType } from "@codevisor/machine-routes"

import { run, type CodevisorServerServices } from "../server-context.js"

const storeAttachmentInput = async (
  services: CodevisorServerServices,
  input: Parameters<typeof captureAssistantFile>[1]
) => {
  if (!("path" in input)) return services.attachments.put(input.data)
  if ((await services.files.pathInfo(input.path)).kind !== "file")
    throw new Error("Attachment path is not a regular file")
  return services.attachments.putStream(await services.files.readBytes(input.path))
}

export const captureAssistantFile = async (
  services: CodevisorServerServices,
  input:
    | { readonly path: string }
    | { readonly data: Buffer; readonly name: string; readonly mimeType: string },
  existing: ReadonlyArray<AttachmentRef> = [],
  fileId: string = randomUUID()
): Promise<AttachmentRef> => {
  const stored = await storeAttachmentInput(services, input)
  for (const ref of existing) {
    const metadata = await run(services.db.getFileMetadata(ref.fileId))
    if (metadata?.sha256 === stored.sha256) return ref
  }
  const name = "path" in input ? basename(input.path) : input.name
  const mimeType = "path" in input ? filesystemMimeType(input.path) : input.mimeType
  const file = await run(
    services.db.createDiskFile({
      id: fileId,
      name,
      mimeType,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
      kind: mimeType.startsWith("image/") ? "image" : "file",
      createdAt: new Date().toISOString()
    })
  )
  const size = await mediaSizeIfShown(services.attachments.objectPath(stored.sha256), mimeType)
  return { ...attachmentRef(file), ...size }
}
