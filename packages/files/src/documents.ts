import { createHash, randomUUID } from "node:crypto"
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import type { Dirent, Stats } from "node:fs"
import { readdir } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { errorCode, FileError } from "./file-error.js"

export interface FileDocument {
  readonly path: string
  readonly content: string | null
  readonly version: string
  readonly size: number
  readonly writable: boolean
  readonly reason: string | null
}

export interface DocumentEntry {
  readonly name: string
  readonly path: string
  readonly isDirectory: boolean
  readonly isSymbolicLink: boolean
}

const textLimit = 4 * 1024 * 1024
const revision = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex")

type Encoding = "utf-8" | "utf-16le" | "utf-16be"

const encodingByItsMark = (bytes: Buffer): Encoding => {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le"
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be"
  return "utf-8"
}

const textContent = (bytes: Buffer): string | null => {
  const encoding = encodingByItsMark(bytes)
  if (encoding === "utf-8" && bytes.includes(0)) return null
  try {
    const text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes)
    return text.includes("\0") ? null : text
  } catch {
    return null
  }
}

const encoded = (content: string, encoding: Encoding): Buffer => {
  if (encoding === "utf-8") return Buffer.from(content, "utf8")
  const bytes = Buffer.from(content.startsWith("\ufeff") ? content : `\ufeff${content}`, "utf16le")
  return encoding === "utf-16le" ? bytes : bytes.swap16()
}

const editBlockedReason = (
  info: Stats,
  content: string | null,
  writable: boolean
): string | null => {
  if (info.size > textLimit)
    return "This file is too large to edit. The editor supports files up to 4 MB."
  if (content === null) return "This file uses a binary or unsupported text format."
  if (!writable) return "This file is read-only."
  return null
}

const readTextSizedFile = (path: string, info: Stats): Buffer | null => {
  if (info.size <= textLimit) return readFileSync(path)
  return null
}

const canWrite = (path: string, info: Stats): boolean => {
  if (info.nlink !== 1) return false
  try {
    accessSync(path, constants.W_OK)
    accessSync(dirname(path), constants.W_OK)
    return true
  } catch {
    return false
  }
}

const snapshot = (path: string): FileDocument & { readonly encoding: Encoding } => {
  const canonicalPath = realpathSync(path)
  const info = statSync(canonicalPath)
  if (!info.isFile()) throw new FileError("This path points to a folder.", "not_a_file")
  const writable = canWrite(canonicalPath, info)
  const bytes = readTextSizedFile(canonicalPath, info)
  const content = bytes === null ? null : textContent(bytes)
  return {
    path: canonicalPath,
    content,
    version: bytes === null ? `${info.size}:${info.mtimeMs}` : revision(bytes),
    size: info.size,
    writable: writable && content !== null,
    reason: editBlockedReason(info, content, writable),
    encoding: bytes === null ? "utf-8" : encodingByItsMark(bytes)
  }
}

const document = (path: string): FileDocument => {
  const { encoding: _, ...known } = snapshot(path)
  return known
}

const triesForProgramsThatLookOnlyForAMoment = 5

const renameOverOpenFile = async (from: string, to: string): Promise<void> => {
  for (let tries = 1; ; tries++) {
    try {
      return renameSync(from, to)
    } catch (error) {
      const windowsSaysSomebodyHasIt = ["EACCES", "EBUSY", "EPERM"].includes(errorCode(error) ?? "")
      if (process.platform !== "win32" || !windowsSaysSomebodyHasIt) throw error
      if (tries === triesForProgramsThatLookOnlyForAMoment)
        throw new FileError(
          "Another program is using this file. Close it there, then save again.",
          "file_in_use"
        )
      await sleep(100)
    }
  }
}

const replaceDocument = async (path: string, bytes: Buffer, version: string): Promise<void> => {
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`)
  let fd: number | undefined
  try {
    const info = statSync(path)
    fd = openSync(temporary, "wx", info.mode & 0o777)
    writeFileSync(fd, bytes)
    fchmodSync(fd, info.mode & 0o777)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    if (revision(readFileSync(path)) !== version) {
      throw new FileError(
        "This file changed while saving. Your edits are still available.",
        "file_conflict"
      )
    }
    await renameOverOpenFile(temporary, path)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try {
      unlinkSync(temporary)
    } catch {}
  }
}

const editableBytes = (content: string, encoding: Encoding = "utf-8"): Buffer => {
  const bytes = encoded(content, encoding)
  if (bytes.length > textLimit || textContent(bytes) === null) {
    throw new FileError("Save a text file smaller than 4 MB.", "file_too_large")
  }
  return bytes
}

export const readDocument = async (path: string): Promise<FileDocument> => document(path)

export const saveDocument = async (
  path: string,
  content: string,
  version: string
): Promise<FileDocument> => {
  editableBytes(content)
  const current = snapshot(path)
  if (current.version !== version) {
    throw new FileError(
      "This file changed on the machine. Review the changes before saving.",
      "file_conflict"
    )
  }
  if (current.reason !== null) throw new FileError(current.reason, "permission_denied")
  await replaceDocument(current.path, editableBytes(content, current.encoding), version)
  return document(current.path)
}

export const createDocument = async (path: string, content: string): Promise<FileDocument> => {
  writeFileSync(path, editableBytes(content), { flag: "wx" })
  return document(path)
}

const documentEntry = (path: string, entry: Dirent): ReadonlyArray<DocumentEntry> => {
  try {
    const target = join(path, entry.name)
    const info = statSync(target)
    if (!info.isDirectory() && !info.isFile()) return []
    return [
      {
        name: entry.name,
        path: target,
        isDirectory: info.isDirectory(),
        isSymbolicLink: entry.isSymbolicLink()
      }
    ]
  } catch {
    return []
  }
}

export const documentEntries = async (
  path: string,
  showHidden: boolean
): Promise<ReadonlyArray<DocumentEntry>> => {
  const entries = await readdir(path, { withFileTypes: true })
  return entries
    .filter((entry) => showHidden || !entry.name.startsWith("."))
    .flatMap((entry) => documentEntry(path, entry))
    .toSorted(
      (a, b) =>
        Number(b.isDirectory) - Number(a.isDirectory) ||
        a.name.localeCompare(b.name, "en", { numeric: true })
    )
}
