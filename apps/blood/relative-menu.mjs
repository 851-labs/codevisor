import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { agentActions } from "./agent-actions.mjs"
import { workspaceFamily } from "./inspector-agents.mjs"
import { validId } from "./records.mjs"
import { openRelative, relativeTarget, requireRelative, resolveRelative } from "./relative-tabs.mjs"
import { projectNavigation } from "./workspaces.mjs"

export function relativeMenu(context) {
  const { info, routes, verifyTab, get, write } = context
  const editable = typeof write === "function" && !!context.registry
  const issued = new WeakMap()
  const pending = new Set()

  const projectChats = context.project ?? projectNavigation
  function family(id, listing, fresh = projectChats(info, listing)) {
    const owner = routes.get(id)
    const old = issued.get(owner)
    const next = new Map()
    const cursor = listing.eventCursor
    const decorate = (chat, subject, links) => {
      const badge = validId(chat.session.harnessId) ? { harness: chat.session.harnessId } : {}
      if (!editable) return badge
      const auth = relativeTarget(chat, subject, links, { ...context, listing, fresh })
      if (!auth) return badge
      const prior = old?.get(chat.id)
      if (prior && cursor < prior.cursor) return badge
      const key = prior && isDeepStrictEqual(auth, prior.auth) ? prior.key : randomUUID()
      next.set(chat.id, { owner, cursor, key, auth })
      return {
        ...badge,
        agent_key: key,
        ...(auth.tab ? { available: true, attach: true } : {}),
        ...(auth.manage ? { manage: true } : {})
      }
    }
    const result = workspaceFamily({ info, routes, verifyTab, decorate }, id, listing, fresh)
    if (editable) issued.set(owner, next)
    return result
  }

  function find(source, id, key) {
    const entry = issued.get(routes.get(source))?.get(id)
    requireRelative(entry && entry.key === key)
    return entry
  }

  async function inspect(source, id, key) {
    const entry = find(source, id, key)
    requireRelative(entry.auth.manage)
    const listing = await get("navigation")
    find(source, id, key)
    const { session, project } = resolveRelative(context, entry, listing)
    return { session, project, side: entry.auth.side }
  }

  const action = agentActions({
    get,
    inspect,
    reconciled: context.registry?.reconciled,
    write: (method, path, body, verify) => write(method, path, body, verify, "relative")
  })

  async function select(line) {
    const route = "@relative"
    const failure = { route, ok: false }
    try {
      requireRelative(line.startsWith(route + ":") && Buffer.byteLength(line) <= 4096)
      const input = JSON.parse(line.slice(route.length + 1))
      const { id, source, key, op } = input
      const entry = find(source, id, key)
      requireRelative(!pending.has(id))
      pending.add(id)
      try {
        let reply
        if (op === "open") {
          requireRelative(Object.keys(input).length === 4 && entry.auth.tab)
          reply = await openRelative(context, entry)
        } else reply = await action(input)
        const side = entry.auth.side
        if (side && reply.ok) {
          if (reply.agent_archived) context.routes.delete(id)
          context.registry.updateChat(side.id, id, reply.agent_name)
          context.sidebar?.refresh()
        }
        return { route, ticket: key, ...reply }
      } finally {
        pending.delete(id)
        issued.get(entry.owner)?.delete(id)
      }
    } catch {
      return failure
    }
  }

  return { family, select: editable ? select : undefined }
}

export function relativeMutation(method, path, body) {
  const chat = /^sessions\/[a-z0-9_-]{1,128}$/i
  const archive = /^agents\/[a-z0-9_-]{1,128}\/archive$/i
  const tab =
    /^workspaces\/[a-z0-9_-]{1,128}\/panes\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i.exec(
      path
    )
  if (method === "PUT" && tab && validId(body?.resourceId)) {
    requireRelative(
      isDeepStrictEqual(body, {
        id: tab[1],
        providerId: "codevisor",
        paneType: "chat",
        title: "Chat",
        resourceKind: "session",
        resourceId: body.resourceId
      })
    )
  } else if (method === "PATCH" && chat.test(path)) {
    requireRelative(
      typeof body?.title === "string" && body.title.trim() && body.title.length <= 256
    )
    requireRelative(isDeepStrictEqual(body, { title: body.title, titleIntent: "rename" }))
  } else requireRelative(method === "POST" && archive.test(path) && isDeepStrictEqual(body, {}))
  return { status: 200 }
}
