import { isDeepStrictEqual } from "node:util"

import { composerDrafts } from "./composer-drafts.mjs"
import { validId } from "./records.mjs"

const route = "@draft"
const refused = { route, ok: false }

export function draftService(storage, info, routes, bots) {
  const drafts = composerDrafts(storage, info)
  const records = new Map([["", { target: "new", scope: "" }]])

  function conversations(open) {
    return async (id) => {
      const reply = await open(id)
      if (reply?.ok !== true || reply.route !== id || reply.archived) return reply
      if (validId(id)) {
        const chat = routes.get(id)
        if (chat?.id === id && !chat.path && !chat.archived && chat.serverId === info.id)
          register(id, chat, "")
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

  function request(line) {
    try {
      if (typeof line !== "string" || !line.startsWith("@draft:") || line.length > 400000)
        return refused
      const data = JSON.parse(line.slice(7))
      if (!validRequest(data)) return refused
      const { chat, scope, key, text } = data
      const record = records.get(chat)
      if (!record || scope !== record.scope) return refused
      if (chat && !scope && record.target !== routes.get(chat)) return refused
      if (!key) {
        if (text) return refused
        record.snapshot ??= drafts.load(record.target)
        if (!record.snapshot) return refused
        return { route, ok: true, key: record.snapshot.key, draft_text: record.snapshot.text }
      }
      if (key !== record.snapshot?.key || !drafts.change({ key, text })) return refused
      record.snapshot.text = text
      return { route, ok: true, key }
    } catch {
      return refused
    }
  }

  return { request, conversations }
}

function validRequest(value) {
  return (
    value &&
    typeof value === "object" &&
    Object.keys(value).length === 4 &&
    ["chat", "scope", "key", "text"].every((key) => typeof value[key] === "string")
  )
}
