import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { validName } from "./bot-create.mjs"
import { directoryEditors } from "./bot-delivery.mjs"
import { botEvents, botTyping } from "./bot-events.mjs"
import { botRows } from "./bot-history.mjs"
import { alertRows, botMarks } from "./bot-marks.mjs"
import { BotMedia } from "./bot-media.mjs"
import { earlierBotPage, latestBotPage, saveHistory } from "./bot-pages.mjs"
import { botReadHandler, offerBotRead } from "./bot-read.mjs"
import { projectBots, verifyBot } from "./bot-roster.mjs"
import { botSectionLabels, botSections } from "./bot-sections.mjs"
import { readThread } from "./bot-thread.mjs"
import { galleryPage } from "./gallery.mjs"
import { verifiedDetails } from "./info-panel.mjs"
import { botArtwork, choicePortraits, conversationArtwork } from "./mascots.mjs"
import { validId } from "./records.mjs"
import { threadReply } from "./thread-reply.mjs"

export function botDirectory(info, get, delivery, readPost, files = false, questions) {
  const artwork = conversationArtwork()
  const media = files ? new BotMedia(get) : undefined
  let editors = new Map()
  let routes = new Map()
  let generation = 0
  let rosterDesigns = []
  let currentHome
  let roster = ""
  let revision = 0
  let lastHistory
  let choiceGeneration = 0
  let offer

  const groups = botSections(
    () => list(true),
    () => roster
  )
  const marks = botMarks(readPost, verifyEditor, (editor) => {
    const key = roster
    revision++
    if (currentHome?.expected.id === editor.route.id) currentHome.read = undefined
    return () => roster === key && editors.get(editor.route.id) === editor
  })
  const read = botReadHandler(
    readPost,
    () => currentHome,
    verify,
    () => {
      revision++
    },
    marks.change
  )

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
    return { ...directory, bots, navigation, sections }
  }

  function leave() {
    currentHome = undefined
    media?.clear()
  }

  async function load() {
    const current = ++generation
    leave()
    routes = new Map()
    roster = ""
    rosterDesigns = []
    const next = await prepareDirectory(await list(true))
    install(current, next)
    return { route: "@bots", ...next.reply }
  }

  async function choices() {
    const current = ++choiceGeneration
    const directory = await list(false)
    const bots = directory.rows
      .filter((row) => directory.routes.get(row.id).state === "active")
      .map(({ id, name, symbol }) => ({ id, name, symbol }))
    await choicePortraits(bots, directory.bots).catch(() => undefined)
    if (current !== choiceGeneration) throw new Error("Superseded bot choices")

    const targets = new Map()
    for (const bot of bots) {
      const target = directory.routes.get(bot.id)
      bot.id = randomUUID()
      targets.set(bot.id, target)
    }
    offer = { targets }
    return { route: "@bot-choices", ok: true, bots }
  }

  async function portraits() {
    const current = rosterDesigns
    const bots = current.map(({ id, name, symbol }) => ({ id, name, symbol }))
    await choicePortraits(bots, current)
    if (current !== rosterDesigns) throw new Error("Superseded bot portraits")
    return { route: "@bot-portraits", ok: true, bots }
  }

  async function jump(token) {
    const expected = offer?.targets.get(token)
    if (!expected) throw new Error("Unknown bot choice")
    offer.targets.delete(token)
    offer.selected = expected

    const current = generation
    const next = await prepareDirectory(await list(true), expected)
    if (offer?.selected !== expected) throw new Error("Superseded bot choice")
    return { route: "@bot-jump:" + token, ...select(current, next, expected) }
  }

  async function created(expected, confirm) {
    const current = generation
    const directory = await list(true)
    verifyBot(expected, confirm(directory))
    const next = await prepareDirectory(directory, expected)
    return select(current, next, expected)
  }

  function select(current, next, expected) {
    install(current, next)
    generation++
    choiceGeneration++
    offer = undefined
    return { selected_bot: expected.id, ...next.reply }
  }

  function install(current, next) {
    if (current !== generation) throw new Error("Superseded bot list")
    editors = directoryEditors(next.routes, editors)
    routes = next.routes
    roster = randomUUID()
    next.reply.bot_list = roster
    if (readPost) next.reply.layout = groups.offer(roster, next)
    if (!next.reply.layout) {
      const labels = botSectionLabels(next.sections)
      if (labels.length) next.reply.bot_sections = labels
    }
    marks.project(next.reply.bots, editors, next.navigation, true)
    rosterDesigns = next.designs
    leave()
    if (lastHistory && !isDeepStrictEqual(lastHistory.owner, routes.get(lastHistory.owner.id)))
      lastHistory = undefined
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
    if (currentHome?.expected !== expected) media?.clear()
    if (!validId(id) || !expected || !validId(expected.session))
      throw new Error("Unknown bot conversation")
    if (!isDeepStrictEqual(lastHistory?.owner, expected)) lastHistory = undefined
    const previous = lastHistory?.history
    const prior = currentHome
    const home = { expected, threads: new Set() }
    currentHome = home
    revision++
    const reading = loadHome(home, prior, previous)
    home.ready = reading.then(Boolean, () => false)
    return reading
  }

  async function loadHome(home, prior, previous) {
    const { expected } = home
    const { id } = expected
    const initial = await verify(expected)
    const path = "sessions/" + expected.session
    const context = await get(path + "/transcript?limit=32").catch(() => undefined)
    const page = await get(path + "/conversation?limit=32")
    const rows = botRows(expected, page)
    const listing = await verify(expected)
    const look = listing.bots.find((b) => b?.id === id)?.mascot
    const reply = await artwork(look, page.working).catch(() => ({}))
    if (page.working && botTyping(expected, context)) reply.bot_typing = true
    if (currentHome !== home) throw new Error("Superseded bot conversation")
    const editor = editors.get(id)
    if (editor) {
      reply.bot_scope = editor.token
      if (readPost)
        Object.assign(reply, offerBotRead(home, initial.navigation, listing.navigation, page, rows))
      if (Number.isSafeInteger(context?.eventCursor) && context.eventCursor >= 0)
        reply.cursor = context.eventCursor
      reply.bot_activity = listing.rows.find((row) => row.id === id)
      if (delivery && currentHome === home) {
        const state = await delivery.offerBot(editor, listing, page, get, () =>
          verifyEditor(editor)
        )
        Object.assign(reply, state)
        if (questions) {
          const active = () => currentHome === home && !home.page && editors.get(id) === editor
          Object.assign(reply, await questions.offerBot(editor, listing, context, active))
        }
      }
    }
    if (currentHome !== home) throw new Error("Superseded bot conversation")
    const name = listing.bots.find((row) => row?.id === id)?.name
    if (
      delivery &&
      validName(name) &&
      listing.rows.some((row) => row.id === id && row.name === name)
    ) {
      const same =
        prior?.verified &&
        !prior.page &&
        prior.expected === expected &&
        prior.archive?.name === name
      home.archive = same ? prior.archive : { name, key: randomUUID() }
      reply.bot_archive = home.archive.key
    }
    const history = latestBotPage(
      expected,
      rows,
      page,
      botEvents(expected, context),
      reply,
      previous
    )
    home.verified = true
    lastHistory = { owner: expected, history }
    return showHistory(home, history)
  }

  function showHistory(home, history) {
    const owner = home.expected
    const check = async () => {
      if (home !== currentHome || home.page) throw new Error("Bot conversation changed")
      await verify(owner)
      if (home !== currentHome || home.page) throw new Error("Bot conversation changed")
    }
    const reply = saveHistory(home, history)
    if (reply.bot_scope && owner.state === "active") media?.offer(owner, history, check)
    else media?.clear()
    if (delivery && reply.bot_scope) editors.get(owner.id)?.quotes.offer(history)
    return reply
  }

  async function archive({ key, id, name, archived }, write) {
    const home = currentHome
    if (
      !home?.verified ||
      home.page ||
      !home.archive ||
      home.expected.id !== id ||
      home.archive.key !== key ||
      home.archive.name !== name ||
      archived !== (home.expected.state === "active")
    )
      throw new Error("Unavailable bot archive")
    home.archive = undefined
    const before = await verify(home.expected)
    if (
      currentHome !== home ||
      home.page ||
      before.bots.find((row) => row?.id === id)?.name !== name
    )
      throw new Error("Changed bot archive")
    try {
      const saved = await write("PATCH", "bots/" + encodeURIComponent(id), { isArchived: archived })
      const expected = {
        ...home.expected,
        state: archived ? "archived" : "active",
        archivedAt: saved.archivedAt ?? ""
      }
      if (
        currentHome !== home ||
        home.page ||
        saved.id !== id ||
        saved.name !== name ||
        saved.isArchived !== archived ||
        saved.serverId !== expected.server ||
        saved.createdAt !== expected.botCreated ||
        saved.projectId !== expected.project ||
        saved.workspaceId !== expected.workspace ||
        saved.sessionId !== expected.session ||
        (archived ? !expected.archivedAt : saved.archivedAt != null)
      )
        throw new Error("Unexpected archive result")
      const result = await created(expected, (fresh) => {
        if (
          currentHome !== home ||
          home.page ||
          fresh.bots.find((row) => row?.id === id)?.name !== name
        )
          throw new Error("Changed archived bot")
        return fresh.routes.get(id)
      })
      return { key, archived, ...result }
    } catch {
      return { ok: false, reason: "unconfirmed" }
    }
  }

  async function earlier(query) {
    const parts = query.split(":")
    const home = currentHome
    const history = home?.history
    if (
      !history?.before ||
      parts.length !== 4 ||
      parts[0] !== "bot-history" ||
      parts[1] !== "bot" ||
      parts[2] !== home.expected.id ||
      parts[3] !== history.before ||
      home.page
    )
      throw new Error("Stale bot history")
    const check = async () => {
      await verify(home.expected)
      if (currentHome !== home || home.history !== history || home.page)
        throw new Error("Superseded bot history")
    }
    await check()
    const result = await earlierBotPage(home.expected, history, get)
    await check()
    lastHistory = { owner: home.expected, history: result }
    return showHistory(home, result)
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
    const retained = previous?.id === target ? previous : undefined
    const result = await threadReply(owner, target, page, fresh, retained, !!cursor)
    if (routes.get(id) !== owner || home !== currentHome || home.page !== previous)
      throw new Error("Superseded bot thread")
    home.page = result.page
    media?.clear()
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

  function idleHome(id) {
    const home = currentHome
    if (
      !home?.verified ||
      home.expected.id !== id ||
      home.expected.state !== "active" ||
      routes.get(id) !== home.expected ||
      !editors.has(id)
    )
      return undefined
    return home
  }

  async function editTarget(id, scope, selected) {
    if (selected && !currentHome?.verified) await currentHome?.ready
    const editor = editors.get(id)
    if (!editor || editor.token !== scope || !idleHome(id)) throw new Error("No selected bot")
    const fresh = await verifyEditor(editor)
    if (selected && !currentHome?.verified) await currentHome?.ready
    if (!idleHome(id)) throw new Error("Bot selection changed")
    const bot = fresh.bots.find((row) => row?.id === id)
    return { expected: editor.route, bot, navigation: fresh.navigation }
  }

  function alerts() {
    const start = generation
    return async (navigation) => {
      const fresh = projectBots(info, navigation, await get("bots"))
      const bot_alerts = alertRows(fresh, navigation)
      return () => (start === generation ? { bot_alerts } : undefined)
    }
  }

  function watch() {
    if (!roster || !editors.size) return undefined
    const key = roster
    const started = revision
    return async (navigation) => {
      const fresh = projectBots(info, navigation, await get("bots"))
      const bots = fresh.rows.filter(
        ({ id, archived }) =>
          !archived && editors.has(id) && isDeepStrictEqual(routes.get(id), fresh.routes.get(id))
      )
      return () => {
        if (key === roster && started === revision && bots.length) {
          marks.project(bots, editors, navigation)
          return { bot_list: key, bots }
        }
        return undefined
      }
    }
  }

  return {
    watch,
    alerts,
    leave,
    media,
    load,
    choices,
    portraits,
    archive,
    jump,
    created,
    conversation,
    open,
    panel,
    earlier,
    idleHome,
    owner: (id) => routes.get(id),
    editTarget,
    section: readPost ? groups.change : undefined,
    read
  }
}

async function prepareDirectory(directory, expected) {
  if (expected) verifyBot(expected, directory.routes.get(expected.id))
  const icons = new Map()
  const art = await botArtwork(directory.rows, directory.bots, icons).catch(() => ({}))
  const designs = directory.rows
    .filter(({ id }) => icons.has(id) && directory.routes.get(id).state === "active")
    .map(({ id, name, symbol }) => ({ id, name, symbol, mascot: icons.get(id) }))
  return {
    routes: directory.routes,
    sections: directory.sections,
    rows: directory.rows,
    navigation: directory.navigation,
    designs,
    reply: { ok: true, bots: directory.rows, ...art }
  }
}
