import { hash } from "node:crypto"
import { createRequire } from "node:module"
import { posix } from "node:path"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")

export async function photo(data, tree, options = {}) {
  const ext = options.ext ?? "jpg"
  const kind = ext === "jpg" ? "jpeg" : ext
  const name = "plaza." + ext
  Object.assign(tree.image, { name, path: posix.join(tree.root, name) })
  const sample = sharp({ create: { width: 8, height: 4, channels: 3, background: "#6f68c3" } })
  const bytes = options.bytes ?? (await sample.toFormat(kind).toBuffer())
  const { path } = tree.image
  const mtime = 1760000045123
  const info = {
    path,
    content: null,
    writable: false,
    reason: "Binary",
    size: bytes.length,
    version: bytes.length > 4194304 ? bytes.length + ":" + mtime : hash("sha256", bytes)
  }
  const headers = [
    ["content-type", "image/" + kind],
    ["content-disposition", "inline; filename*=UTF-8''" + encodeURIComponent(name)],
    ["etag", '"' + bytes.length.toString(16) + "-" + (mtime * 1000).toString(16) + '"']
  ]
  const reply = { headers, bytes }
  const before = data.get
  const request = "fs/file?" + new URLSearchParams({ path })
  const events = []
  data.get = async (route) => {
    if (route !== "fs/document?" + new URLSearchParams({ path })) return before(route)
    events.push("metadata")
    return info
  }
  data.getImage = async (route) => {
    if (route !== request) throw new Error("Unexpected image")
    events.push("file")
    tree.hooks.image?.()
    return reply
  }
  return { reply, info, headers, events, request, bytes }
}
