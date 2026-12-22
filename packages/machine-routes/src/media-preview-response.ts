import { MediaPreviewBusy } from "@codevisor/files"

import { errorCode, HttpFailure } from "./http.js"

export const servedMediaPreview = async (preview: () => Promise<Buffer>): Promise<Buffer> => {
  try {
    return await preview()
  } catch (cause) {
    throw mediaPreviewFailure(cause)
  }
}

const mediaPreviewFailure = (cause: unknown): unknown => {
  if (cause instanceof MediaPreviewBusy) return new HttpFailure(503, cause.message, "preview_busy")
  if (errorCode(cause) === "ERR_MODULE_NOT_FOUND")
    return new HttpFailure(
      422,
      "Media previews are unavailable on this machine.",
      "preview_unavailable"
    )
  if (isServerFault(cause)) return cause

  console.error(`Could not create media preview: ${failureMessage(cause)}`)
  return new HttpFailure(422, "Couldn't create a preview of this file.", "preview_unavailable")
}

const isServerFault = (cause: unknown): boolean => typeof errorCode(cause) === "string"

const failureMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
