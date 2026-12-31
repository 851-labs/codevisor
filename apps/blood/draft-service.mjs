import { isDeepStrictEqual } from "node:util"

import { composerDrafts } from "./composer-drafts.mjs"
import { draftAttachments } from "./draft-attachments.mjs"
import { validId } from "./records.mjs"
import { attachmentLimit } from "./staging.mjs"

const route = "@draft"
const refused = { route, ok: false }

export function draftService(storage, info, routes, bots, options) {
  const drafts = composerDrafts(storage, info)
  const files = options?.files
  let blobs
  if (files) {
    try {
      blobs = draftAttachments(options.home, files)
    } catch {}
  }
  const records = new Map([["", { target: "new", scope: "" }]])
  let checked = false

  function conversations(open) {
    return async (id) => {
      const reply = await open(id)
      if (reply?.ok !== true || reply.route !== id || reply.archived) return reply
      if (validId(id)) {
        const chat = routes.get(id)
        if (chat?.id === id && !chat.path && !chat.archived && chat.serverId === info.id)
          if (chat.botAgent) {
            if (validId(reply.bot_agents?.scope)) register(id, chat, reply.bot_agents.scope)
          } else register(id, chat, "")
      } else if (id.startsWith("bot:") && validId(id.slice(4)) && validId(reply.bot_scope)) {
        const bot = bots.idleHome(id.slice(4))?.expected
        if (bot?.id === id.slice(4)) register(id, { bot }, reply.bot_scope)
      }
      return reply
    }
  }

  function register(id, target, scope) {
    const record = records.get(id)
    if (record?.scope === scope && isDeepStrictEqual(record.target, target)) {
      record.target = target
      return
    }
    records.set(id, { target, scope })
  }

  async function request(line) {
    try {
      if (typeof line !== "string" || !line.startsWith("@draft:") || line.length > 400000)
        return refused
      const data = JSON.parse(line.slice(7))
      if (!validRequest(data)) return refused
      const { chat, scope, key, text, files: ids = [] } = data
      const record = records.get(chat)
      if (!record || scope !== record.scope || record.busy) return refused
      const current = () =>
        record === records.get(chat) && (!chat || !!scope || record.target === routes.get(chat))
      if (!current()) return refused
      record.busy = true
      try {
        if (!key) {
          if (text || ids.length || data.discard_missing) return refused
          return await load(record, current)
        }
        if (key !== record.snapshot?.key) return refused
        if (Boolean(record.missing?.length) !== (data.discard_missing === true)) return refused
        return await save(record, text, ids, current)
      } finally {
        record.busy = false
      }
    } catch {
      return refused
    }
  }

  async function load(record, current) {
    if (!checked && blobs) {
      checked = true
      await drafts.cleanup(blobs.remove)
      if (!current()) return refused
    }
    const snapshot = record.snapshot ?? drafts.load(record.target)
    if (!snapshot) return refused
    const { key, text, attachments = [] } = snapshot
    const reply = { route, ok: true, key, draft_text: text }
    if (attachments.length) {
      if (!blobs) return refused
      if (
        record.preview &&
        !record.missing.length &&
        record.preview.every((asset) => files.valid([asset.id]))
      ) {
        reply.draft_assets = structuredClone(record.preview)
        return reply
      }
      const selected = new Map(
        (record.preview ?? [])
          .filter((asset) => files.valid([asset.id]))
          .map((asset) => [record.selected.get(asset.id).key, asset])
      )
      const recovered = await blobs.recover(attachments.filter((ref) => !selected.has(ref.key)))
      if (!current()) {
        await Promise.all(recovered.map(({ asset }) => files.release(asset.id)))
        return refused
      }
      for (const { asset, ref } of recovered) selected.set(ref.key, asset)
      const entries = attachments
        .filter((ref) => selected.has(ref.key))
        .map((ref) => ({ ref, asset: selected.get(ref.key) }))
      record.selected = new Map(entries.map(({ ref, asset }) => [asset.id, ref]))
      reply.draft_assets = entries.map(({ asset }) => asset)
      record.preview = structuredClone(reply.draft_assets)
      record.missing = attachments.filter((ref) => !selected.has(ref.key)).map((ref) => ref.name)
      if (record.missing.length) reply.draft_missing = record.missing.slice()
    }
    record.snapshot = snapshot
    return reply
  }

  async function save(record, text, ids, current) {
    const { key, attachments: previous = [] } = record.snapshot
    if (ids.length && (!blobs || !files.valid(ids))) return refused
    const selected = new Map()
    for (const id of ids) {
      const ref = record.selected?.get(id)
      if (ref && blobs.available(ref)) selected.set(id, ref)
    }
    const added = ids.filter((id) => !selected.has(id))
    let created = []
    if (added.length) created = await blobs.stash(added)
    for (const [i, id] of added.entries()) selected.set(id, created[i])
    const attachments = ids.map((id) => selected.get(id))
    if (
      !current() ||
      (ids.length && !files.valid(ids)) ||
      attachments.some((ref) => !blobs.available(ref)) ||
      !drafts.change({ key, text, attachments })
    ) {
      if (created.length) await blobs.remove(created)
      return refused
    }
    record.snapshot = { key, text, attachments }
    record.selected = selected
    record.missing = []
    if (
      !isDeepStrictEqual(
        record.preview?.map((asset) => asset.id),
        ids
      )
    )
      record.preview = undefined
    if (previous.some((ref) => !attachments.some((item) => item.key === ref.key))) {
      await drafts.cleanup(blobs.remove)
    }
    return { route, ok: true, key }
  }

  return { request, conversations }
}

function validRequest(value) {
  if (!value || typeof value !== "object") return false
  const supplied = Object.hasOwn(value, "files")
  const discard = Object.hasOwn(value, "discard_missing")
  if (discard && typeof value.discard_missing !== "boolean") return false
  if (
    supplied &&
    !(
      Array.isArray(value.files) &&
      value.files.length <= attachmentLimit &&
      value.files.every((id) => typeof id === "string" && validId(id))
    )
  )
    return false
  return (
    Object.keys(value).length === 4 + Number(supplied) + Number(discard) &&
    ["chat", "scope", "key", "text"].every((key) => typeof value[key] === "string")
  )
}
