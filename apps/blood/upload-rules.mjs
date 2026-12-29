import { basename, extname } from "node:path"

export class MissingAttachment extends Error {
  constructor(fileId) {
    super("The uploaded file is no longer available")
    this.fileId = fileId
  }
}

export function reference(receipt, expected) {
  if (!verifiedUpload(receipt, expected)) throw new Error("Could not verify file upload.")

  const { id: fileId, name, mimeType, sizeBytes, kind } = receipt
  return Object.freeze({ fileId, name, mimeType, sizeBytes, kind })
}

export function validAttachments(refs) {
  if (!Array.isArray(refs) || refs.length > maxAttachments) return false
  const seen = new Set()
  for (const ref of refs) {
    if (!hasFields(ref, referenceFields) || !validFile(ref.fileId, ref) || seen.has(ref.fileId))
      return false
    seen.add(ref.fileId)
  }
  return true
}

export function sameAttachments(actual, expected) {
  const echo = actual ?? []
  const refs = expected ?? []
  return (
    Array.isArray(echo) &&
    validAttachments(refs) &&
    echo.length === refs.length &&
    refs.every((ref, index) => sameReference(echo[index], ref))
  )
}

export function fileType(name) {
  if (typeof name !== "string") return binary
  const base = basename(name).toLowerCase()
  if (textFiles.has(base)) return "text/plain"
  return types.get(extname(base).slice(1)) ?? binary
}

const maxAttachments = 10
const maxUploadBytes = 500 * 1024 * 1024
const headerLimit = 32
const stagedFields = ["name", "mimeType", "sizeBytes", "sha256"]
const receiptFields = ["id", "createdAt", "kind", ...stagedFields]
const referenceFields = ["fileId", "name", "mimeType", "sizeBytes", "kind"]
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const sha256 = /^[a-f\d]{64}$/
const mediaType = /^[a-z\d][a-z\d!#$&^_-]{0,126}\/[a-z\d][a-z\d!#$&^_.+-]{0,126}$/i

function verifiedUpload(receipt, expected) {
  if (!hasFields(receipt, receiptFields) || !hasFields(expected, stagedFields)) return false
  if (!validFile(receipt.id, receipt, expected.header)) return false
  if (!validCreationTime(receipt.createdAt)) return false
  if (typeof receipt.sha256 !== "string" || !sha256.test(receipt.sha256)) return false

  return (
    typeof expected.name === "string" &&
    receipt.name === uploadedName(expected.name) &&
    receipt.mimeType === storedMimeType(expected.mimeType) &&
    receipt.sizeBytes === expected.sizeBytes &&
    receipt.sha256 === expected.sha256
  )
}

function sameReference(actual, expected) {
  if (!hasFields(actual, referenceFields)) return false
  return referenceFields.every((key) => actual[key] === expected[key])
}

function hasFields(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function validCreationTime(value) {
  return typeof value === "string" && new Date(value).toJSON() === value
}

function validFile(id, file, header) {
  const { name, mimeType, sizeBytes } = file
  if (typeof id !== "string" || !uuid.test(id)) return false
  if (!validName(name)) return false
  if (typeof mimeType !== "string" || !mediaType.test(mimeType)) return false
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > maxUploadBytes) return false
  if (header !== undefined && !validHeader(header, sizeBytes)) return false
  return validKind(file, header)
}

function validHeader(header, sizeBytes) {
  return header instanceof Uint8Array && header.byteLength === Math.min(sizeBytes, headerLimit)
}

const imageSignatures = [
  [0, [0x89, 0x50, 0x4e, 0x47]],
  [0, [0xff, 0xd8, 0xff]],
  [0, [0x47, 0x49, 0x46, 0x38]],
  [8, [0x57, 0x45, 0x42, 0x50]]
]
const minSignatureBytes = Math.min(
  ...imageSignatures.map(([offset, bytes]) => offset + bytes.length)
)

function validKind({ kind, mimeType, sizeBytes }, header) {
  if (mimeType.startsWith("image/")) return kind === "image"
  if (header === undefined)
    return kind === "file" || (kind === "image" && sizeBytes >= minSignatureBytes)

  const image = imageSignatures.some(([offset, bytes]) =>
    bytes.every((byte, index) => header[offset + index] === byte)
  )
  return kind === (image ? "image" : "file")
}

export function validName(name) {
  return (
    typeof name === "string" &&
    name.trim() !== "" &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(name) &&
    uploadedName(name) === name
  )
}

function uploadedName(name) {
  return name.replace(/[/\\:\0]/g, "_").replace(/^\.+/, "") || "attachment"
}

function storedMimeType(contentType) {
  if (typeof contentType !== "string" || /\p{Cc}/u.test(contentType)) return undefined
  return contentType.split(";", 1)[0].trim()
}

const binary = "application/octet-stream"
const textFiles = new Set([
  "readme",
  "license",
  "makefile",
  "dockerfile",
  "justfile",
  "codeowners",
  ".gitignore",
  ".gitattributes",
  ".editorconfig"
])

function byExtension(groups) {
  const result = new Map()
  for (const [type, extensions] of Object.entries(groups)) {
    for (const extension of extensions.split(/\s+/)) result.set(extension, type)
  }
  return result
}

const types = byExtension({
  "image/png": "png",
  "image/apng": "apng",
  "image/jpeg": "jpg jpeg jfif jpe",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/tiff": "tif tiff",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
  "image/svg+xml": "svg svgz",
  "image/x-icon": "ico",
  "image/x-portable-anymap": "pnm",
  "image/x-portable-pixmap": "ppm",
  "image/x-portable-graymap": "pgm",
  "image/x-portable-bitmap": "pbm",

  "video/mp4": "mp4",
  "video/x-m4v": "m4v",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "video/x-msvideo": "avi",
  "video/mpeg": "mpg mpeg",
  "video/3gpp": "3gp",
  "video/ogg": "ogv",
  "audio/mpeg": "mp3",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav wave",
  "audio/flac": "flac",
  "audio/ogg": "ogg oga opus",
  "audio/aiff": "aif aiff",
  "audio/x-caf": "caf",

  "model/gltf-binary": "glb",
  "model/gltf+json": "gltf",
  "model/obj": "obj",
  "model/stl": "stl",
  "model/ply": "ply",
  "model/3mf": "3mf",
  "model/vnd.usdz+zip": "usdz",
  "application/pdf": "pdf",
  "application/rtf": "rtf",
  "application/epub+zip": "epub",
  "application/msword": "doc",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",

  "application/zip": "zip",
  "application/gzip": "gz tgz",
  "application/x-tar": "tar",
  "application/x-bzip2": "bz2",
  "application/x-xz": "xz",
  "application/zstd": "zst",
  "application/x-7z-compressed": "7z",
  "application/x-rar-compressed": "rar",

  "text/plain": `txt text log rst org ini conf cfg lock blood c h hpp cc cpp m mm py rb go zig
    java kt scala cs php lua dart pl vue svelte`,
  "text/markdown": "md markdown mdx",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "text/html": "html htm",
  "text/xml": "xml",
  "text/css": "css",
  "text/x-scss": "scss",
  "text/x-yaml": "yaml yml",
  "text/x-toml": "toml",
  "text/x-rust": "rs",
  "text/x-swift": "swift",
  "text/x-diff": "diff patch",
  "text/javascript": "js jsx cjs",
  "application/javascript": "mjs",
  "text/typescript": "ts tsx mts cts",
  "application/json": "json jsonc",
  "application/x-ndjson": "jsonl ndjson",
  "application/x-sql": "sql",
  "application/x-sh": "sh bash zsh fish"
})
