import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkouts } from "./bot-projects.mjs"
import { verifyBot, projectBots } from "./bot-roster.mjs"
import { validId } from "./records.mjs"

function ensure(value) {
  if (!value) throw new Error("Bot has changed")
}

function inventory(owner, { navigation, bots, routes }) {
  verifyBot(owner, routes.get(owner.id))
  ensure(
    owner.state === "archived" && owner.archivedAt && Number.isFinite(Date.parse(owner.archivedAt))
  )
  const bot = bots.find((row) => row?.id === owner.id)
  ensure(bot && bot.isArchived === true && bot.archivedAt === owner.archivedAt)
  const { rootPath, name, projects } = bot
  checkouts(rootPath, bot)
  const location = navigation.projects.find((row) => row.id === owner.project)?.locations
  ensure(
    Array.isArray(location) &&
      location.length === 1 &&
      location[0].folderPath === rootPath &&
      location[0].serverId === owner.server
  )
  const workspace = navigation.workspaces.find((row) => row.id === owner.workspace)
  ensure(workspace && (!workspace.rootDirectory || workspace.rootDirectory === rootPath))
  for (const other of bots) {
    if (other === bot) continue
    ensure(
      validId(other?.id) &&
        other.id.toLowerCase() !== owner.id.toLowerCase() &&
        other.projectId !== owner.project &&
        other.workspaceId !== owner.workspace &&
        other.sessionId !== owner.session
    )
    if (other.serverId === owner.server && other.rootPath) {
      ensure(
        other.rootPath !== rootPath &&
          !other.rootPath.startsWith(rootPath + "/") &&
          !rootPath.startsWith(other.rootPath + "/")
      )
    }
  }
  const sessions = navigation.sessions.filter((row) => row?.projectId === owner.project)
  for (const row of sessions) {
    ensure(
      row.serverId === owner.server &&
        validId(row.id) &&
        row.createdAt &&
        !row.isGenerating &&
        (!row.sidebarState || row.sidebarState === "idle" || row.isArchived)
    )
  }
  return {
    name,
    rootPath,
    projects,
    updatedAt: bot.updatedAt,
    chats: sessions.map((row) => [row.id, row.createdAt, row.workspaceId, row.archivedAt])
  }
}

export function offerRemoval(owner, first, second) {
  try {
    const snapshot = inventory(owner, first)
    ensure(isDeepStrictEqual(snapshot, inventory(owner, second)))
    return { key: randomUUID(), snapshot }
  } catch {
    return undefined
  }
}

export function botLifecycle({ info, selected, verify, created, deleted }) {
  async function archive({ key, id, name, archived }, write) {
    const home = selected()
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
    home.removal = undefined
    const before = await verify(home.expected)
    if (
      selected() !== home ||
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
        selected() !== home ||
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
          selected() !== home ||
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

  async function remove({ key, id, name }, write) {
    const home = selected()
    const offer = home?.removal
    ensure(
      offer &&
        home.verified &&
        !home.page &&
        home.expected.id === id &&
        key === offer.key &&
        offer.snapshot.name === name
    )
    const owner = home.expected
    home.removal = undefined
    home.archive = undefined
    function active() {
      ensure(selected() === home && !home.page && home.verified)
    }
    function validate({ navigation, bots }) {
      active()
      const { routes } = projectBots(info, navigation, bots)
      ensure(isDeepStrictEqual(offer.snapshot, inventory(owner, { navigation, bots, routes })))
    }
    validate(await verify(owner))
    const absent = ({ navigation, bots }) => {
      active()
      ensure(
        !bots.some(
          (row) =>
            row == null ||
            row.id === id ||
            row.projectId === owner.project ||
            row.workspaceId === owner.workspace ||
            row.sessionId === owner.session
        )
      )
      ensure(!navigation.projects.some((row) => row.id === owner.project))
      ensure(
        !navigation.sessions.some(
          (row) => row.id === owner.session || row.projectId === owner.project
        )
      )
      ensure(
        !navigation.workspaces.some(
          (row) => row.id === owner.workspace || row.projectId === owner.project
        )
      )
    }
    try {
      await write("DELETE", "bots/" + encodeURIComponent(id), undefined, validate, "bot-delete")
      active()
      return { key, removed_bot: id, ...(await deleted(absent)) }
    } catch {
      return { ok: false, reason: "unconfirmed" }
    }
  }
  return { archive, remove }
}
