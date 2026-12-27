import type { AttachmentRef } from "@codevisor/api"

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const maxImagesPerEvent = 8
const maxImageBytes = 20 * 1024 * 1024
const maxDepth = 4

export interface InlineImage {
  readonly data: string
  readonly mimeType: string
}

const inlineImage = (value: Readonly<Record<string, unknown>>): InlineImage | undefined => {
  if (value.type !== "image") return undefined
  if (typeof value.data === "string" && typeof value.mimeType === "string") {
    return { data: value.data, mimeType: value.mimeType }
  }
  const source = value.source
  return isRecord(source) &&
    source.type === "base64" &&
    typeof source.data === "string" &&
    typeof source.media_type === "string"
    ? { data: source.data, mimeType: source.media_type }
    : undefined
}

const storableImage = (image: InlineImage): boolean =>
  image.mimeType.startsWith("image/") &&
  image.data.length > 0 &&
  Math.floor((image.data.length * 3) / 4) <= maxImageBytes

const collectImages = (value: unknown, depth: number, found: Map<object, InlineImage>): void => {
  if (depth > maxDepth || found.size >= maxImagesPerEvent) return
  if (Array.isArray(value)) {
    for (const element of value) collectImages(element, depth + 1, found)
  } else if (isRecord(value)) {
    const image = inlineImage(value)
    if (image !== undefined) {
      if (storableImage(image)) found.set(value, image)
      return
    }
    for (const child of Object.values(value)) collectImages(child, depth + 1, found)
  }
}

export const toolImageCandidates = (
  payload: Readonly<Record<string, unknown>>
): Map<object, InlineImage> => {
  const found = new Map<object, InlineImage>()
  if (payload.sessionUpdate !== "tool_call_update" && payload.sessionUpdate !== "tool_call") {
    return found
  }
  collectImages(payload.rawOutput, 0, found)
  collectImages(payload.content, 0, found)
  return found
}

export const replaceImages = (
  value: unknown,
  saved: ReadonlyMap<object, AttachmentRef>,
  stripInline = false
): unknown => {
  if (Array.isArray(value))
    return value.map((element) => replaceImages(element, saved, stripInline))
  if (!isRecord(value)) return value
  const attachment = saved.get(value)
  if (attachment !== undefined || (stripInline && inlineImage(value))) {
    return isRecord(value.source)
      ? { ...value, source: { ...value.source, data: "" }, attachment }
      : { ...value, data: "", attachment }
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, replaceImages(child, saved, stripInline)])
  )
}
