import { botHistory } from "./bot-history.mjs"
import { projectBots, verifyBot } from "./bot-roster.mjs"
import { botArtwork, portrait } from "./mascots.mjs"
import { validId } from "./records.mjs"

export function botDirectory(info, get) {
  let routes = new Map()
  let generation = 0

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
    return { ...directory, bots }
  }

  async function load() {
    const current = ++generation
    routes = new Map()
    const directory = await list(true)
    const art = await botArtwork(directory.rows, directory.bots).catch(() => ({}))
    if (current !== generation) throw new Error("Superseded bot list")
    routes = directory.routes
    return { route: "@bots", ok: true, bots: directory.rows, ...art }
  }

  async function conversation(id) {
    const expected = routes.get(id)
    if (!validId(id) || !expected || !validId(expected.session))
      throw new Error("Unknown bot conversation")
    async function verify() {
      const fresh = await list(false)
      if (routes.get(id) !== expected) throw new Error("Superseded bot conversation")
      verifyBot(expected, fresh.routes.get(id))
      return fresh.bots.find((b) => b?.id === id)?.mascot
    }
    const look = await verify()
    const page = await get("sessions/" + expected.session + "/conversation?limit=32")
    const reply = botHistory(expected, page)
    const icon = await portrait(look).catch(() => undefined)
    await verify()
    if (icon) reply.portrait = icon
    return reply
  }

  return { load, conversation }
}
