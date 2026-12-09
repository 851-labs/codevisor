import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, extname, isAbsolute, join } from "node:path"

import { detectMimeType } from "nodemailer/lib/mime-funcs"

import type { Attachment } from "./gmail-api.js"
import { megabytes, tooLargeForGmail } from "./gmail-attachment-limits.js"
import type { OutgoingFile } from "./gmail-compose.js"
import { GmailToolError } from "./gmail-labels.js"

export interface GmailFiles {
  save(messageId: string, attachment: Attachment, content: Buffer): Promise<string>
  read(path: string): Promise<OutgoingFile>
}

export const localGmailFiles = (directory = join(tmpdir(), "codevisor-gmail")): GmailFiles => ({
  save: async (messageId, attachment, content) => {
    const folder = join(directory, messageId, attachment.id)
    await mkdir(folder, { recursive: true })
    const path = join(folder, safeFileName(attachment.filename))
    await writeFile(path, content)
    return path
  },
  read: async (requested) => {
    const path = expandedPath(requested)
    const size = await fileSize(path)
    const filename = basename(path)
    if (tooLargeForGmail(size)) throw new GmailToolError(fileTooLarge(filename, size))

    return {
      filename,
      mimeType: detectMimeType(extname(filename).slice(1)),
      content: await readFile(path)
    }
  }
})

const safeFileName = (name: string): string =>
  fitted(name.normalize("NFC").replace(unsafeCharacters, "_").replace(edgeDotsAndSpaces, "")) ||
  "attachment"

const expandedPath = (path: string): string => {
  const expanded = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path
  if (!isAbsolute(expanded))
    throw new GmailToolError(
      `Attach files by absolute path, such as /Users/ana/report.pdf: ${path}`
    )

  return expanded
}

const fileSize = async (path: string): Promise<number> => {
  const found = await stat(path).catch(() => undefined)
  if (found === undefined) throw new GmailToolError(`No file at ${path}.`)
  if (!found.isFile())
    throw new GmailToolError(
      `${path} isn't a file. Attach files one by one, or zip a folder first.`
    )

  return found.size
}

const fileTooLarge = (filename: string, size: number): string =>
  `${filename} is ${megabytes(size)} MB. Gmail allows 25 MB of attachments per email; share bigger files with a link instead.`

const fitted = (name: string): string => {
  if (Buffer.byteLength(name) <= maxNameBytes) return name

  const extension = extname(name).slice(0, maxExtensionChars)
  const stem = name.slice(0, name.length - extname(name).length)
  return withinBytes(stem, maxNameBytes - Buffer.byteLength(extension)) + extension
}

const withinBytes = (text: string, limit: number): string => {
  let kept = ""
  let bytes = 0
  for (const character of text) {
    bytes += Buffer.byteLength(character)
    if (bytes > limit) break
    kept += character
  }
  return kept
}

const unsafeCharacters = /[\p{Cc}\p{Cf}/\\:]/gu
const edgeDotsAndSpaces = /^[.\s]+|[.\s]+$/g
const maxNameBytes = 255
const maxExtensionChars = 16
