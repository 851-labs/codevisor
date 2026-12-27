import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { botAnchor, botEcho } from "./bot-echo.mjs"
import { promptEcho } from "./delivery-echo.mjs"
import { botDestination, checkoutIdentity } from "./delivery-rules.mjs"

export function issueBotPrompt({ token, route }, listing, page, get, verify) {
  try {
    const target = botDestination(route, listing)
    if (!target) return undefined
    return {
      route,
      target,
      checkout: checkoutIdentity(target.route.root),
      ticket: randomUUID(),
      anchor: botAnchor(route, page),
      bot: { token, get, verify }
    }
  } catch {
    return undefined
  }
}

export function readBotEcho(entry, page) {
  const path = "sessions/" + entry.route.session + "/conversation?limit=32&before="
  return botEcho(entry, page, (before) => entry.bot.get(path + before))
}

function unchanged(entry, listing, detail) {
  const target = botDestination(entry.route, listing, detail)
  if (!target || !isDeepStrictEqual(target, entry.target)) return false
  return isDeepStrictEqual(checkoutIdentity(target.route.root), entry.checkout)
}

export async function checkBotPrompt(entry) {
  const { get, verify } = entry.bot
  const id = entry.route.session
  const path = "sessions/" + id
  if (!unchanged(entry, await verify())) return "conflict"
  const [detail, queue, page] = await Promise.all([
    get(path),
    get(path + "/queue"),
    get(path + "/conversation?limit=32")
  ])
  if (!Array.isArray(queue) || !detail?.session) return "conflict"
  const prompt = promptEcho({ ...entry, route: { id } }, detail, queue)
  if (prompt === "conflict") return "conflict"
  const seen = await readBotEcho(entry, page)
  if (seen === "conflict" || !unchanged(entry, await verify(), detail)) return "conflict"
  return seen === "confirmed" ? seen : prompt
}
