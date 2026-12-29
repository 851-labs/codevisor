import { safeFileName } from "./conversation.mjs"
import { requireFiles } from "./prompt-input.mjs"
import { validId } from "./records.mjs"
import { validAttachments, validName } from "./upload-rules.mjs"

export function editableFiles({ attachments = [] }) {
  return validAttachments(attachments) && attachments.every(safeFileName)
}

export function originals(entry, row) {
  const edit = entry.wire.queue_edits.find(({ id }) => id === row.id)
  if (!edit) return []
  return (row.attachments ?? []).map(({ name, kind }, slot) => ({
    id: "kept-" + edit.version + "-" + slot,
    ...(kind === "image" ? { picture: true } : {}),
    name
  }))
}

const keptId = /^kept-([a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12})-([0-9])$/

export function queueCards(cards) {
  if (!Array.isArray(cards) || !cards.length || cards.length > 10)
    throw new Error("Invalid queue files")
  let revision
  return cards.map(({ id, name, picture }, slot) => {
    const match = validId(id) && keptId.exec(id)
    if (!match || Number(match[2]) !== slot || !validName(name) || !safeFileName({ name }))
      throw new Error("Invalid queue file")
    revision ??= match[1]
    if (revision !== match[1]) throw new Error("Mixed queue revisions")
    return picture === true ? { id, name, picture: true } : { id, name }
  })
}

export function queueSelection(entry, row, ids, files) {
  if (!Array.isArray(ids) || ids.length > 10 || new Set(ids).size !== ids.length) return undefined
  const existing = originals(entry, row)
  const kept = []
  const added = []
  let last = -1
  for (const id of ids) {
    if (!validId(id)) return undefined
    if (!id.startsWith("kept-")) {
      added.push(id)
      continue
    }
    const index = existing.findIndex((item) => item.id === id)
    if (index <= last || added.length) return undefined
    kept.push(row.attachments[index])
    last = index
  }
  if (added.length) {
    const names = files?.uploadNames(added)
    if (names?.length !== added.length || names.some((name) => !safeFileName({ name })))
      return undefined
  }
  return { kept, added, changed: kept.length !== existing.length || added.length > 0 }
}

export async function prepareEdit(plan, files) {
  const { kept, added } = plan.selection
  requireFiles(files, added)
  let uploaded = []
  if (added.length) uploaded = await files.upload(added)
  if (!Array.isArray(uploaded) || uploaded.length !== added.length)
    throw new Error("Incomplete upload")
  const attachments = [...kept, ...uploaded]
  if (!editableFiles({ attachments })) throw new Error("Invalid queue attachments")
  plan.body.attachments = attachments
}

export function forgetMissing(plan, files, fileId) {
  if (!plan.selection || !plan.body.attachments) return
  const { added, kept } = plan.selection
  const index = plan.body.attachments.findIndex((ref) => ref.fileId === fileId) - kept.length
  if (index >= 0) files.forgetUpload(added[index], fileId)
}
