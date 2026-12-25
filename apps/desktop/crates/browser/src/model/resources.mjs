export function resolveAsset(url, primary, objectURL, missing, embedded) {
  if (url === primary) return objectURL
  if (
    /^data:(?:image\/(?:png|jpeg|webp|gif|avif|bmp)|application\/(?:octet-stream|gltf-buffer));base64,/i.test(
      url
    )
  )
    return url
  if (embedded.has(url)) return url
  missing()
  if (primary.endsWith(".obj") && /\.mtl(?:[?#]|$)/i.test(url)) {
    throw new Error("External material library")
  }
  return "data:application/octet-stream;base64,"
}
