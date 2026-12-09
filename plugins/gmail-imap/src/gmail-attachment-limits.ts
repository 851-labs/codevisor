import { extname } from "node:path"

import type { OutgoingFile } from "./gmail-compose.js"
import { GmailToolError } from "./gmail-labels.js"

export const maxAttachmentBytes = 25_000_000

export const tooLargeForGmail = (bytes: number): boolean => bytes > maxAttachmentBytes

export const megabytes = (bytes: number): string => (bytes / bytesPerMegabyte).toFixed(1)

export const withinGmailLimits = (
  files: ReadonlyArray<OutgoingFile>
): ReadonlyArray<OutgoingFile> => {
  const blocked = files.find((file) => blockedExtensions.has(extensionOf(file.filename)))
  if (blocked !== undefined) throw new GmailToolError(blockedType(blocked.filename))

  const total = files.reduce((sum, file) => sum + file.content.byteLength, 0)
  if (tooLargeForGmail(total)) throw new GmailToolError(tooLargeTogether(total))

  return files
}

const extensionOf = (filename: string): string => extname(filename).slice(1).toLowerCase()

const blockedType = (filename: string): string =>
  `Gmail doesn't allow .${extensionOf(filename)} files as attachments, even zipped, so ${filename} can't be attached. Share it with a link instead.`

const tooLargeTogether = (bytes: number): string =>
  `The attachments add up to ${megabytes(bytes)} MB. Gmail allows 25 MB per email; share bigger files with a link instead, or split them across emails.`

const bytesPerMegabyte = 1_000_000

const blockedExtensions = new Set([
  "ade",
  "adp",
  "apk",
  "appx",
  "appxbundle",
  "bat",
  "cab",
  "chm",
  "cmd",
  "com",
  "cpl",
  "diagcab",
  "diagcfg",
  "diagpkg",
  "dll",
  "dmg",
  "ex",
  "ex_",
  "exe",
  "hta",
  "img",
  "ins",
  "iso",
  "isp",
  "jar",
  "jnlp",
  "js",
  "jse",
  "lib",
  "lnk",
  "mde",
  "mjs",
  "msc",
  "msi",
  "msix",
  "msixbundle",
  "msp",
  "mst",
  "nsh",
  "pif",
  "ps1",
  "scr",
  "sct",
  "shb",
  "sys",
  "vb",
  "vbe",
  "vbs",
  "vhd",
  "vxd",
  "wsc",
  "wsf",
  "wsh",
  "xll"
])
