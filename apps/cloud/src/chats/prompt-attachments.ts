import { MAX_UPLOAD_BYTES } from "@codevisor/api"
import { z } from "zod"

export const promptAttachment = z.object({
  fileId: z.string().min(1).max(200),
  name: z.string().min(1).max(512),
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.int().min(0).max(MAX_UPLOAD_BYTES),
  kind: z.enum(["image", "file"])
})
export const promptAttachments = z.array(promptAttachment).max(64)
