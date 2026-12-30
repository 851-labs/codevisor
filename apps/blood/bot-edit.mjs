import { isDeepStrictEqual } from "node:util"

import { normalized, validName } from "./bot-create.mjs"
import { botLooks } from "./bot-looks.mjs"
import { botProjects } from "./bot-projects.mjs"
import { verifyBot } from "./bot-roster.mjs"
import { botSessionOptions } from "./bot-session-options.mjs"
import { validId } from "./records.mjs"

function requireCurrent(condition) {
  if (!condition) throw new Error("Bot profile unavailable")
}

function profile(bot, owner, looks) {
  requireCurrent(
    bot?.id === owner.id &&
      bot.serverId === owner.server &&
      bot.workspaceId === owner.workspace &&
      bot.sessionId === owner.session &&
      bot.projectId === owner.project &&
      bot.createdAt === owner.botCreated &&
      bot.isArchived === false &&
      !bot.archivedAt &&
      validName(bot.name)
  )
  return { name: bot.name, mascot: looks.validate(normalized(bot.mascot)) }
}

export async function botEdit({ id, scope, directory, write, get, info }) {
  requireCurrent(validId(id) && validId(scope) && typeof write === "function")
  const { expected, bot, navigation } = await directory.editTarget(id, scope)
  const looks = botLooks(await get("bot-mascots"))
  const original = profile(bot, expected, looks)
  let attempted
  let confirmed = false

  function unchanged(record) {
    requireCurrent(isDeepStrictEqual(original, profile(record, expected, looks)))
  }

  async function readCurrent() {
    const current = await directory.editTarget(id, scope)
    verifyBot(expected, current.expected)
    unchanged(current.bot)
    return current
  }

  const projects = botProjects({ info, bot, readCurrent, unchanged, write })

  async function save(value, appearance) {
    requireCurrent(!confirmed && validName(value))
    const name = value.trim()
    const mascot = looks.validate(appearance)
    const target = { name, mascot }
    if (attempted) {
      requireCurrent(isDeepStrictEqual(attempted, target))
    } else {
      const changes = {}
      if (name !== original.name) changes.name = name
      if (!isDeepStrictEqual(mascot, original.mascot)) {
        const latest = botLooks(await get("bot-mascots"))
        changes.mascot = latest.validate(mascot)
      }
      requireCurrent(Object.keys(changes).length > 0)
      await readCurrent()
      attempted = target
      const result = await write("PATCH", "bots/" + encodeURIComponent(id), changes)
      requireCurrent(isDeepStrictEqual(target, profile(result, expected, looks)))
    }
    const result = await directory.created(expected, (fresh) => {
      const updated = fresh.bots.find((row) => row?.id === id)
      requireCurrent(isDeepStrictEqual(target, profile(updated, expected, looks)))
      return fresh.routes.get(id)
    })
    confirmed = true
    return result
  }

  return {
    name: original.name,
    look: original.mascot,
    looks,
    save,
    projects,
    session: botSessionOptions({ info, expected, bot, navigation, get, readCurrent, write }),
    pending: () => !!attempted
  }
}
