import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { botEvents } from "./bot-events.mjs"
import { botHistory } from "./bot-history.mjs"
import { projectBots, verifyBot } from "./bot-roster.mjs"
import { readThread } from "./bot-thread.mjs"
import { galleryPage } from "./gallery.mjs"
import { verifiedDetails } from "./info-panel.mjs"
import { botArtwork, portrait } from "./mascots.mjs"
import { validId } from "./records.mjs"
import { threadReply } from "./thread-reply.mjs"

export function botDirectory(info, get, delivery) {
  const editors = new Map()
  let routes = new Map()
  let generation = 0
  let currentHome

  async function list(grouped) {
    const [navigation, bots, sections] = await Promise.all([
      get("navigation"),
      get("bots"),
      grouped ? get("sync/bot-sections") : undefined
    ])
    if (
      !Array.isArray(bots) ||
      !Array.isArray(navigation?.projects) ||
      !Array.isArray(navigation.workspaces) ||
      !Array.isArray(navigation.sessions)
    )
      throw new Error("Invalid bot list")
    const directory = projectBots(info, navigation, bots, sections)
    return { ...directory, bots, navigation }
  }

  async function load() {
    const current = ++generation
    routes = new Map()
    currentHome = undefined
    const directory = await list(true)
    const art = await botArtwork(directory.rows, directory.bots).catch(() => ({}))
    if (current !== generation) throw new Error("Superseded bot list")
    routes = directory.routes
    for (const [id, editor] of editors)
      if (!isDeepStrictEqual(editor.route, routes.get(id))) editors.delete(id)
    for (const [id, route] of routes)
      if (route.state === "active" && !editors.has(id))
        editors.set(id, { route, token: randomUUID() })
    return { route: "@bots", ok: true, bots: directory.rows, ...art }
  }

  async function verify(expected) {
    const fresh = await list(false)
    if (routes.get(expected.id) !== expected) throw new Error("Superseded bot conversation")
    verifyBot(expected, fresh.routes.get(expected.id))
    return fresh
  }

  async function verifyEditor(editor) {
    const { id } = editor.route
    if (editors.get(id) !== editor) throw new Error("Bot editor changed")
    const route = routes.get(id)
    verifyBot(editor.route, route)
    const fresh = await verify(route)
    if (editors.get(id) !== editor) throw new Error("Bot editor changed")
    return fresh
  }

  async function conversation(id) {
    const expected = routes.get(id)
    if (!validId(id) || !expected || !validId(expected.session))
      throw new Error("Unknown bot conversation")
    const home = { expected, threads: new Set() }
    currentHome = home
    const fresh = await verify(expected)
    const look = fresh.bots.find((b) => b?.id === id)?.mascot
    const path = "sessions/" + expected.session
    const [page, events, icon] = await Promise.all([
      get(path + "/conversation?limit=32"),
      get(path + "/transcript?limit=32")
        .then((context) => botEvents(expected, context))
        .catch(() => []),
      portrait(look).catch(() => undefined)
    ])
    const reply = botHistory(expected, page, new Date(), events)
    const listing = await verify(expected)
    const editor = editors.get(id)
    if (editor) {
      reply.bot_scope = editor.token
      if (delivery && currentHome === home) {
        const state = await delivery.offerBot(editor, listing, page, get, () =>
          verifyEditor(editor)
        )
        Object.assign(reply, state)
      }
    }
    if (currentHome !== home) throw new Error("Superseded bot conversation")
    for (const line of reply.lines) if (line.thread) home.threads.add(line.thread)
    home.verified = true
    if (icon) reply.portrait = icon
    return reply
  }

  async function panel(route) {
    const match = /^(info|media|links):bot:([a-zA-Z0-9_-]{1,128})$/.exec(route)
    const home = currentHome
    if (
      !match ||
      !home?.verified ||
      home.expected.id !== match[2] ||
      home.expected.state !== "active"
    )
      throw new Error("Unknown bot workspace")
    const owner = home.expected
    async function context() {
      const fresh = await verify(owner)
      if (currentHome !== home) throw new Error("Superseded bot workspace")
      return { owner, listing: fresh.navigation }
    }
    if (match[1] === "info") return verifiedDetails(route, get, context)
    await context()
    const data = await get(
      "workspaces/" + encodeURIComponent(owner.workspace) + "/" + match[1] + "?limit=60"
    )
    await context()
    return galleryPage(route, data)
  }

  async function thread(id, target, cursor) {
    const home = currentHome
    if (!home || home.expected.id !== id || !home.threads.has(target))
      throw new Error("Unknown bot thread")
    const previous = home.page
    if (cursor && (previous?.id !== target || cursor !== previous.before))
      throw new Error("Stale thread page")
    const owner = home.expected
    await verify(owner)
    const page = await readThread(get, owner, target, cursor ? Number(cursor) : undefined)
    const fresh = await verify(owner)
    const result = await threadReply(owner, target, page, fresh, cursor ? previous : undefined)
    if (routes.get(id) !== owner || home !== currentHome || home.page !== previous)
      throw new Error("Superseded bot thread")
    home.page = result.page
    return result.reply
  }

  async function open(route) {
    const parts = route.split(":")
    if (parts[0] !== "bot" || !validId(parts[1])) throw new Error("Invalid bot route")
    if (parts.length === 2) return conversation(parts[1])
    if (
      !validId(parts[2]) ||
      parts.length > 4 ||
      (parts.length === 4 && !/^[1-9]\d{0,15}$/.test(parts[3]))
    )
      throw new Error("Invalid thread route")
    return thread(parts[1], parts[2], parts[3])
  }

  return { load, conversation, open, panel }
}
