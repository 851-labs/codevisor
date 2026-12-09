import type { MessageStructureObject } from "imapflow"
import { detectExtension } from "nodemailer/lib/mime-funcs"

import type { Attachment } from "./gmail-api.js"

export const attachmentsOf = (structure: MessageStructureObject | undefined): Array<Attachment> => {
  if (structure === undefined) return []

  return leavesOf(structure, "").filter(isFile).map(attachmentOf)
}

interface Leaf {
  node: MessageStructureObject
  parentType: string
}

const leavesOf = (node: MessageStructureObject, parentType: string): Array<Leaf> => {
  if (node.type === "message/rfc822" || node.childNodes === undefined) return [{ node, parentType }]

  return node.childNodes.flatMap((child) => leavesOf(child, node.type))
}

const isFile = ({ node }: Leaf): boolean => !node.type.startsWith("multipart/") && !isBodyText(node)

const isBodyText = (node: MessageStructureObject): boolean =>
  bodyTextTypes.has(node.type) && filenameOf(node) === undefined && !isAttached(node)

const attachmentOf = ({ node, parentType }: Leaf): Attachment => ({
  id: node.part ?? singlePartId,
  filename: filenameOf(node) ?? fallbackName(node),
  mimeType: node.type,
  size: decodedSize(node),
  inline: isEmbedded(node, parentType)
})

const filenameOf = (node: MessageStructureObject): string | undefined => {
  const name = node.dispositionParameters?.filename ?? node.parameters?.name
  return name?.trim() === "" ? undefined : name?.trim()
}

const fallbackName = (node: MessageStructureObject): string => {
  if (node.type === "message/rfc822") return `${node.envelope?.subject?.trim() || "message"}.eml`

  return `attachment.${detectExtension(node.type)}`
}

const isAttached = (node: MessageStructureObject): boolean =>
  node.disposition?.toLowerCase() === "attachment"

const isEmbedded = (node: MessageStructureObject, parentType: string): boolean =>
  parentType === "multipart/related" && node.id !== undefined && !isAttached(node)

const decodedSize = (node: MessageStructureObject): number => {
  const size = node.size ?? 0
  if (node.encoding !== "base64") return size

  return Math.round((size * base64BytesPerLine) / base64LineOctets)
}

const bodyTextTypes = new Set(["text/plain", "text/html"])
const singlePartId = "1"
const base64BytesPerLine = 57
const base64LineOctets = 78
