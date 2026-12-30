import { originalBytes } from "./chat-pictures.mjs"
import { imageByteLimit, rasterType } from "./image-input.mjs"
import { validId } from "./records.mjs"

const previewByteLimit = 1024 * 1024
const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export async function mediaBytes({ download, attachment, preview, requireCurrent, deadline }) {
  deadline.throwIfAborted()
  requireCurrent()
  const source = { ...attachment }
  if (!eligibleMedia(source, preview)) throw unavailable()

  const response = await download(source.fileId, preview, deadline)
  let identity = source
  if (preview) identity = previewIdentity(response)
  const bytes = await originalBytes(response, identity, requireCurrent, deadline)

  deadline.throwIfAborted()
  requireCurrent()
  if (rasterType(bytes) !== identity.mimeType) throw unavailable()
  return bytes
}

export function eligibleMedia({ fileId, kind, mimeType, sizeBytes }, preview) {
  if (!validId(fileId) || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) return false
  if (preview === true) {
    if (kind === "file") return /^video\/[a-z0-9.+-]+$/i.test(mimeType)
    return kind === "image" && /^image\/[a-z0-9.+-]+$/i.test(mimeType)
  }

  return (
    preview === false && kind === "image" && imageTypes.has(mimeType) && sizeBytes <= imageByteLimit
  )
}

function previewIdentity(response) {
  const { headers } = response
  const sizeBytes = Number(headers.get("content-length"))
  const bounded = Number.isSafeInteger(sizeBytes) && sizeBytes > 0 && sizeBytes <= previewByteLimit
  if (!bounded || headers.has("content-disposition")) {
    void response.body?.cancel().catch(() => {})
    throw unavailable()
  }
  return { mimeType: "image/png", sizeBytes }
}

function unavailable() {
  return new Error("Media unavailable")
}
