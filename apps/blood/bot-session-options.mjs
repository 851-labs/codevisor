import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { projectBots, verifyBot } from "./bot-roster.mjs"
import { chatOptions, confirmsSelection, offeredConfigChoice } from "./conversation-model.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { botDestination, checkoutIdentity, currentConfiguration } from "./delivery-rules.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"

function requireCurrent(condition) {
  if (!condition) throw new Error("Bot model settings unavailable")
}

function capture(info, expected, bot, navigation, page, queue) {
  verifyBot(expected, projectBots(info, navigation, [bot]).routes.get(expected.id))
  const target = botDestination(expected, { bots: [bot], navigation }, page)
  requireCurrent(target && promptSnapshot(page, queue) && !queue.length)
  const { origin, ...summary } = navigation.sessions.find((row) => row.id === expected.session)
  requireCurrent(origin === "codevisor" && publicSource(summary))
  const { latestBotMessage: _preview, ...session } = page.session
  const fingerprint = currentConfiguration(summary, session, page.stateUpdates)
  const fields = chatOptions({ ...page, session })
  requireCurrent(fingerprint && fields?.model)
  const { settings, ...identity } = target
  const owner = { ...identity, checkout: checkoutIdentity(target.route.root) }
  return { owner, settings, fingerprint, fields }
}

export function botSessionOptions({
  info,
  expected,
  bot: original,
  navigation: opened,
  get,
  readCurrent,
  write
}) {
  const path = "sessions/" + expected.session
  let navCursor = 0
  let sessionCursor = 0
  let offer

  function inspect(bot, navigation, page, queue) {
    requireCurrent(
      Number.isSafeInteger(navigation.eventCursor) && navigation.eventCursor >= navCursor
    )
    requireCurrent(Number.isSafeInteger(page?.eventCursor) && page.eventCursor >= sessionCursor)
    navCursor = navigation.eventCursor
    sessionCursor = page.eventCursor
    return capture(info, expected, bot, navigation, page, queue)
  }

  async function read() {
    const [page, queue] = await Promise.all([get(path), get(path + "/queue")])
    const { navigation, bot } = await readCurrent()
    return { bot, page, snapshot: inspect(bot, navigation, page, queue) }
  }

  function publish(snapshot) {
    offer = { ticket: randomUUID(), snapshot }
    return { ticket: offer.ticket, ...structuredClone(snapshot.fields) }
  }

  async function load(initial = false) {
    offer = undefined
    if (initial) requireCurrent(botDestination(expected, { bots: [original], navigation: opened }))
    return publish((await read()).snapshot)
  }

  async function change({ ticket, field, value }) {
    requireCurrent(offer && ticket === offer.ticket)
    const { snapshot } = offer
    requireCurrent(offeredConfigChoice(snapshot.fields, field, value))
    offer = undefined
    const before = await read()
    requireCurrent(isDeepStrictEqual(before.snapshot, snapshot))
    const body = { configId: field, value, clientActionId: randomUUID() }
    let dispatched = false
    const result = await write("POST", path + "/config", body, (page, { navigation, queue }) => {
      const current = inspect(before.bot, navigation, page, queue)
      requireCurrent(isDeepStrictEqual(current, snapshot))
      dispatched = true
    })
    requireCurrent(dispatched && result?.configId === field)
    requireCurrent(confirmsSelection(result, before.page.session, field, value))
    const after = await read()
    requireCurrent(isDeepStrictEqual(after.snapshot.owner, snapshot.owner))
    const update = after.page.stateUpdates.findLast(
      (row) => row?.sessionUpdate === "config_option_update"
    )
    requireCurrent(confirmsSelection(update, after.page.session, field, value))
    return publish(after.snapshot)
  }

  return { load, change }
}
