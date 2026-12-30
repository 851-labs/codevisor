import { extname } from "node:path"
import { types } from "node:util"

import { label } from "./media-tool-parts.mjs"
import { fileType, validAttachments } from "./upload-rules.mjs"

export function chatFileType(ref) {
  if (!canonicalReference(ref) || !validAttachments([ref])) return undefined
  const { name, mimeType, kind } = ref
  if (kind !== "file" || !publicName(name)) return undefined

  const extension = extname(name).slice(1).toLowerCase()
  const text = textExtensions.has(extension) || textNames.has(name.toLowerCase())
  if (!text && extension !== "pdf" && !saveExtensions.has(extension)) return undefined
  if (!matchesType(name, mimeType, text)) return undefined
  return text || extension === "pdf" ? "preview" : "save"
}

const fields = ["fileId", "name", "mimeType", "sizeBytes", "kind"]

function canonicalReference(ref) {
  if (!ref || typeof ref !== "object" || types.isProxy(ref)) return false
  if (Object.getPrototypeOf(ref) !== Object.prototype) return false
  if (Reflect.ownKeys(ref).length !== fields.length) return false
  return fields.every((key) => {
    const field = Object.getOwnPropertyDescriptor(ref, key)
    return field?.enumerable && Object.hasOwn(field, "value")
  })
}

function publicName(name) {
  return (
    Buffer.byteLength(name) <= 255 &&
    label(name) &&
    !/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(name)
  )
}

function matchesType(name, mimeType, text) {
  if (mimeType === "application/octet-stream") return true
  if (text && mimeType === "text/plain") return true
  const expected = fileType(name)
  return mimeType === expected || aliases.get(expected)?.includes(mimeType)
}

const textNames = new Set(["readme", "license", "codeowners"])
const textExtensions = new Set(
  `txt text log rst org md markdown csv tsv json jsonc jsonl ndjson yaml yml toml
   ini conf cfg lock diff patch swift blood c h hpp cc cpp m mm go zig java kt scala cs dart rs`.split(
    /\s+/
  )
)

const saveExtensions = new Set(
  `rtf docx pptx xlsx odt odp ods
   zip gz tgz tar bz2 xz zst 7z rar
   mp3 m4a aac wav wave flac ogg oga opus aif aiff caf
   mp4 m4v mov webm mkv avi mpg mpeg 3gp ogv`.split(/\s+/)
)

const aliases = new Map([
  ["text/markdown", ["text/x-markdown"]],
  ["text/x-swift", ["text/swift"]],
  ["text/x-yaml", ["application/yaml", "application/x-yaml", "text/yaml"]],
  ["text/x-toml", ["application/toml"]],
  ["application/rtf", ["text/rtf"]],
  ["application/zip", ["application/x-zip-compressed"]],
  ["application/gzip", ["application/x-gzip"]],
  ["application/x-rar-compressed", ["application/vnd.rar"]],
  ["audio/m4a", ["audio/mp4", "audio/x-m4a"]],
  ["audio/wav", ["audio/x-wav"]],
  ["audio/aiff", ["audio/x-aiff"]],
  ["audio/flac", ["audio/x-flac"]],
  ["video/x-m4v", ["video/mp4"]]
])
