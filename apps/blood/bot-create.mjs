import { isDeepStrictEqual } from "node:util"

import { projectBots, verifyBot } from "./bot-roster.mjs"
import { validId } from "./records.mjs"
import { display, unique } from "./workspaces.mjs"

export function botCreation({ info, get, post, fork }) {
  const server = { kind: info?.kind, id: info?.id, machineId: info?.machineId }
  const writable = typeof get === "function" && typeof post === "function"
  const stale = new Set()
  let busy = false
  let attempt

  function checkMachine() {
    const local = server.kind === "local" && validId(server.id) && validId(server.machineId)
    const same =
      info?.kind === server.kind && info.id === server.id && info.machineId === server.machineId
    if (!local || !same) throw failure()
  }

  async function create(key, request, prepare, transfer) {
    if (!writable || busy) throw failure(attempt)
    busy = true
    try {
      checkMachine()
      if (stale.has(key)) throw failure()
      const input = checkedInput(key, request)
      if (fork) {
        if (typeof transfer !== "boolean") throw failure()
        input.transfer = transfer
      }
      if (attempt) {
        if (!isDeepStrictEqual(input, attempt.input)) throw failure()
      } else {
        await submit(input, prepare)
      }
      return await reconcile()
    } catch {
      throw failure(attempt)
    } finally {
      busy = false
    }
  }

  async function submit(input, prepare) {
    const prepared = await prepare(structuredClone(input.request))
    const body = creationBody(input, prepared)
    const bots = await readBots()
    const navigation = await readNavigation()
    const occupied = occupiedIds(bots, navigation)
    if (occupied.has(input.key)) {
      stale.add(input.key)
      throw failure()
    }

    if (fork) {
      await fork.verify()
      body.symbolName = fork.symbolName
    }
    checkMachine()
    attempt = {
      input,
      fork,
      body,
      occupied,
      expectedAccount: prepared.account,
      cursor: navigation.eventCursor,
      kind: "pending"
    }
    let receipt
    try {
      if (fork) {
        const { id, name, mascot, harnessId, configSelections } = body
        receipt = await post("bots/" + encodeURIComponent(fork.id) + "/fork", {
          id,
          name,
          mascot,
          harnessId,
          configSelections,
          moveAgents: input.transfer
        })
      } else receipt = await post("bots", structuredClone(body))
    } catch (error) {
      if (fork) {
        attempt.kind = "conflict"
        throw failure(attempt)
      }
      if (rejected(error?.status)) {
        attempt = undefined
        throw failure()
      }
      return
    }

    observe(receipt)
  }

  async function readBots() {
    checkMachine()
    const bots = await get("bots")
    checkMachine()
    if (!Array.isArray(bots)) throw failure()
    return bots
  }

  async function readNavigation() {
    checkMachine()
    const navigation = await get("navigation")
    checkMachine()
    if (!snapshot(navigation)) throw failure()
    return navigation
  }

  function observe(bot) {
    try {
      confirmBot(attempt, server, bot)
    } catch {
      if (!attempt.identity) attempt.kind = "conflict"
      throw failure()
    }
  }

  async function reconcile() {
    if (attempt.kind === "conflict") throw failure()
    const bots = await readBots()
    const current = observed(bots)
    return verifyNavigation(bots, current, await readNavigation())
  }

  function observed(bots) {
    const current = unique(bots).find((bot) => bot.id === attempt.input.key)
    if (current) observe(current)
    return current
  }

  function verify({ bots, navigation }) {
    checkMachine()
    if (attempt?.kind !== "verified" || !Array.isArray(bots) || !snapshot(navigation))
      throw failure()
    return verifyNavigation(bots, observed(bots), navigation)
  }

  function verifyNavigation(bots, current, navigation) {
    if (attempt.cursor !== undefined && !(navigation.eventCursor >= attempt.cursor)) throw failure()
    attempt.cursor = navigation.eventCursor

    if (!current) throw failure()
    return verifiedRoute(attempt, server, navigation, bots, current)
  }

  return { create, verify }
}

function failure(attempt) {
  const error = new Error("Could not verify bot creation")
  if (attempt) error.pending = true
  return error
}

function rejected(status) {
  return Number.isInteger(status) && status >= 400 && status < 500 && status !== 408
}

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const fields = ["name", "mascot", "harness", "model", "effort", "parameters"]
const accessories = ["hatColor", "eyewearColor"]
const appearance = ["color", "hat", "eyewear"]

function checkedInput(key, request) {
  if (typeof key !== "string" || !uuid.test(key)) throw failure()
  if (!exactFields(request, fields)) throw failure()
  const input = structuredClone(request)
  const { name, mascot, harness, model, effort, parameters } = input
  if (!validName(name) || !validMascot(mascot)) throw failure()
  if (!validId(harness) || !choice(model) || !(effort === "" || choice(effort))) throw failure()
  if (!Array.isArray(parameters) || !parameters.every(parameter)) throw failure()
  return { key, request: input }
}

function exactFields(value, required, optional = []) {
  return (
    value != null &&
    Object.getPrototypeOf(value) === Object.prototype &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Reflect.ownKeys(value).every((key) => required.includes(key) || optional.includes(key))
  )
}

function choice(value) {
  return (
    typeof value === "string" &&
    value !== "" &&
    value.trim() === value &&
    !/[\p{Cc}\p{Cs}]/u.test(value)
  )
}

function parameter(entry) {
  return exactFields(entry, ["field", "value"]) && choice(entry.field) && choice(entry.value)
}

function validMascot(mascot) {
  return exactFields(mascot, appearance, accessories) && Object.values(mascot).every(choice)
}

export function normalized(mascot) {
  return { hatColor: "auto", eyewearColor: "auto", ...mascot }
}

const privateMarkup = /<\/?codevisor-|\]\(|:\/\//i
const secret = /\bbearer\s+\S|(?:token|api[_-]?key|password)["']?\s*[:=]/i
const absolutePath = /(?:^|[\s("'\x60=:])(?:~?\/|[a-z]:\\)\S/i
const identifier = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i

export function validName(value) {
  if (typeof value !== "string") return false
  if (/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) return false
  const name = value.trim()
  if (!/[^\s\p{Default_Ignorable_Code_Point}]/u.test(name) || display(name) !== name) return false
  return ![privateMarkup, secret, absolutePath, identifier].some((pattern) => pattern.test(name))
}

function creationBody({ key, request }, prepared) {
  const { configSelections, mascot } = structuredClone(prepared)
  if (!validMascot(mascot) || !isDeepStrictEqual(normalized(mascot), normalized(request.mascot)))
    throw failure()
  if (!matchesChoices(request, configSelections)) throw failure()
  return {
    id: key,
    name: request.name.trim(),
    symbolName: "sparkles",
    mascot,
    harnessId: request.harness,
    configSelections,
    projectIds: []
  }
}

function matchesChoices({ model, effort, parameters }, config) {
  if (!config || Object.getPrototypeOf(config) !== Object.prototype) return false
  if (!Object.entries(config).every(([key, value]) => choice(key) && choice(value))) return false
  const remaining = new Map(Object.entries(config))
  for (const { field, value } of parameters) {
    if (remaining.get(field) !== value) return false
    remaining.delete(field)
  }
  const values = new Set(remaining.values())
  return values.has(model) && (!effort || values.has(effort))
}

const rowLimit = 128

function snapshot(navigation) {
  const cursor = navigation?.eventCursor
  return (
    Array.isArray(navigation?.projects) &&
    Array.isArray(navigation.workspaces) &&
    Array.isArray(navigation.sessions) &&
    (navigation.panes === undefined || Array.isArray(navigation.panes)) &&
    navigation.deleted === undefined &&
    (cursor === undefined || (Number.isSafeInteger(cursor) && cursor >= 0))
  )
}

function occupiedIds(bots, navigation) {
  if (bots.length >= rowLimit || unique(bots).length !== bots.length) throw failure()
  const occupied = new Set()
  for (const rows of [navigation.projects, navigation.workspaces, navigation.sessions, bots]) {
    for (const row of rows) {
      if (!validId(row?.id)) throw failure()
      occupied.add(row.id.toLowerCase())
    }
  }
  for (const bot of bots) {
    for (const id of homeIds(bot)) if (validId(id)) occupied.add(id.toLowerCase())
  }
  return occupied
}

function homeIds(bot) {
  return [bot.projectId, bot.workspaceId, bot.sessionId]
}

function confirmBot(attempt, server, bot) {
  if (!matchesRequest(bot, server, attempt.body)) throw failure()
  if (attempt.fork) attempt.fork.confirm(bot)
  else if (bot.projects.length !== 0) throw failure()
  const ids = homeIds(bot)
  if (!ids.every(validId)) throw failure()
  const distinct = new Set([bot.id, ...ids].map((id) => id.toLowerCase()))
  if (distinct.size !== ids.length + 1 || ids.some((id) => attempt.occupied.has(id.toLowerCase())))
    throw failure()

  const { createdAt, rootPath } = bot
  if (!choice(createdAt)) throw failure()
  const identity = { ids, createdAt, rootPath }
  if (attempt.identity && !isDeepStrictEqual(attempt.identity, identity)) throw failure()
  attempt.identity = identity
}

function matchesRequest(bot, server, body) {
  return (
    bot?.id === body.id &&
    bot.serverId === server.id &&
    bot.name === body.name &&
    bot.symbolName === body.symbolName &&
    bot.harnessId === body.harnessId &&
    isDeepStrictEqual(bot.configSelections, body.configSelections) &&
    validMascot(bot.mascot) &&
    isDeepStrictEqual(normalized(bot.mascot), normalized(body.mascot)) &&
    bot.isArchived === false &&
    bot.archivedAt == null &&
    Array.isArray(bot.projects)
  )
}

function verifiedRoute(attempt, server, navigation, bots, current) {
  const route = projectBots(server, navigation, bots).routes.get(attempt.input.key)
  if (route?.state !== "active") throw failure()
  const session = navigation.sessions.find((row) => row?.id === route.session)
  if (!matchesSession(current, session)) throw failure()
  if (attempt.expectedAccount !== undefined && attempt.expectedAccount !== session.harnessAccountId)
    throw failure()

  if (attempt.kind === "verified") {
    verifyBot(attempt.route, route)
    if (attempt.account !== session.harnessAccountId) throw failure()
  }
  attempt.kind = "verified"
  attempt.route = route
  attempt.account = session.harnessAccountId
  return route
}

function matchesSession(bot, session) {
  const config = session?.configSelections
  return (
    session?.harnessId === bot.harnessId &&
    (config === undefined || isDeepStrictEqual(config, bot.configSelections))
  )
}
