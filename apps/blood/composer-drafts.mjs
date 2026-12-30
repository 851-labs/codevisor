import { hash, randomUUID } from "node:crypto"

import { isProfileRecord } from "./local-profile.mjs"
import { validId } from "./records.mjs"

const maxDraftBytes = 64 * 1024

export function composerDrafts(profiles, info) {
  const { id: serverId, machineId, kind } = info ?? {}
  const local = validId(serverId) && validId(machineId) && (kind === undefined || kind === "local")
  if (!local || typeof profiles !== "function") return unavailable()

  let readProfile
  try {
    readProfile = profiles("composer-drafts")
  } catch {
    return unavailable()
  }

  const keys = new Map()
  const loaded = new Map()

  function load(route) {
    try {
      const scope = draftScope(serverId, machineId, route)
      if (!scope) return undefined

      const text = draftText(readProfile().profile, scope)
      const key = keys.get(scope) ?? randomUUID()
      keys.set(scope, key)
      loaded.set(key, { scope, revision: hash("sha256", text) })
      return { key, text }
    } catch {
      return undefined
    }
  }

  function change(request) {
    try {
      if (!hasDraftFields(request)) return false
      const { key, text } = request
      const draft = loaded.get(key)
      if (!draft || !validText(text)) return false

      const { profile, save } = readProfile()
      const current = draftText(profile, draft.scope)
      if (hash("sha256", current) !== draft.revision) return false
      if (text === current) return true

      if (text === "") delete profile[draft.scope]
      else profile[draft.scope] = text
      save()
      draft.revision = hash("sha256", text)
      return true
    } catch {
      return false
    }
  }

  return { load, change }
}

function unavailable() {
  return { load: () => undefined, change: () => false }
}

function draftScope(serverId, machineId, route) {
  if (route === "new") return hash("sha256", JSON.stringify([serverId, machineId, "new"]))
  if (route?.bot) {
    const {
      id,
      session,
      workspace,
      botCreated,
      sessionCreated,
      workspaceCreated,
      server,
      machine,
      state
    } = route.bot
    if (
      server !== serverId ||
      machine !== machineId ||
      state !== "active" ||
      ![id, session, workspace].every(validId) ||
      ![botCreated, sessionCreated, workspaceCreated].every(stamp)
    )
      return undefined
    return hash(
      "sha256",
      JSON.stringify([
        serverId,
        machineId,
        "bot",
        id,
        botCreated,
        workspace,
        workspaceCreated,
        session,
        sessionCreated
      ])
    )
  }
  if (!isProfileRecord(route) || route.serverId !== serverId) return undefined

  const { id, createdAt, workspaceId, workspaceCreated } = route
  if (!validId(id) || !validId(workspaceId)) return undefined
  if (!stamp(createdAt) || !stamp(workspaceCreated)) return undefined

  const identity = [serverId, machineId, "chat", workspaceId, workspaceCreated, id, createdAt]
  return hash("sha256", JSON.stringify(identity))
}

function stamp(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
}

function draftText(profile, scope) {
  for (const [key, text] of Object.entries(profile)) {
    if (!/^[0-9a-f]{64}$/.test(key) || !text || !validText(text))
      throw new Error("Invalid composer draft")
  }
  return Object.hasOwn(profile, scope) ? profile[scope] : ""
}

function hasDraftFields(request) {
  return isProfileRecord(request) && Object.hasOwn(request, "key") && Object.hasOwn(request, "text")
}

function validText(text) {
  return (
    typeof text === "string" &&
    text.length <= maxDraftBytes &&
    text.isWellFormed() &&
    Buffer.byteLength(text) <= maxDraftBytes
  )
}
