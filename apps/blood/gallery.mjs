function label(text) {
  if (typeof text !== "string" || text.length > 256 || /[\p{Cc}\p{Cf}]/u.test(text)) return ""
  return text.trim().toWellFormed()
}

export function mediaEntry(item) {
  const file = item?.attachment
  const title = label(file?.name)
  const detail = label(file?.mimeType)
  if (!title || !/^(video|image)\/[a-z0-9.+-]+$/i.test(detail)) return undefined
  return { kind: detail.startsWith("video/") ? "video" : "image", title, detail }
}

export function linkEntry(item) {
  if (typeof item?.url !== "string" || item.url.length > 8192) return undefined
  const url = URL.parse(item.url)
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password)
    return undefined
  const title = label(item.title)
  return {
    kind: "link",
    title: title && !title.includes("://") ? title : url.hostname,
    detail: url.origin
  }
}

export function galleryPage(route, data) {
  const media = route.startsWith("media:")
  const rows = media ? data.media : data.links
  if (!Array.isArray(rows)) throw new Error("Missing workspace results")
  const entries = []
  for (const item of rows.slice(0, 60)) {
    const entry = media ? mediaEntry(item) : linkEntry(item)
    if (entry) entries.push({ id: route + ":" + entries.length, ...entry })
  }
  return {
    route,
    ok: true,
    entries,
    truncated: !!data.nextBefore || rows.length !== entries.length
  }
}
