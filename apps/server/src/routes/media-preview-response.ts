import { MediaPreviewBusy, mediaPreview } from "../infra/media-previews.js"
import { HttpFailure } from "../server-context.js"
import { errorCode } from "../unknown-values.js"

export const servedMediaPreview = async (
  path: string,
  mimeType: string,
  cacheRoot: string,
  version: string
): Promise<Buffer> => {
  try {
    return await mediaPreview(path, mimeType, cacheRoot, version)
  } catch (cause) {
    throw mediaPreviewFailure(cause)
  }
}

const mediaPreviewFailure = (cause: unknown): unknown => {
  if (cause instanceof MediaPreviewBusy) return new HttpFailure(503, cause.message, "preview_busy")
  if (isServerFault(cause)) return cause

  console.error(`Could not create media preview: ${failureMessage(cause)}`)
  return new HttpFailure(422, "Couldn't create a preview of this file.", "preview_unavailable")
}

const isServerFault = (cause: unknown): boolean => typeof errorCode(cause) === "string"

const failureMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
