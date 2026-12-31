import { hash, randomUUID } from "node:crypto"

import { draftReferences } from "./draft-attachments.mjs"
import { isProfileRecord } from "./local-profile.mjs"
import { validId } from "./records.mjs"
import { relayProfile } from "./remote-checkout.mjs"

const maxDraftBytes = 64 * 1024

export function composerDrafts(profiles, info) {
  const { id: serverId, kind } = info ?? {}
  const remote = relayProfile(info)
  const machineId = remote ?? info?.machineId
  const local = validId(serverId) && validId(machineId) && (kind === undefined || kind === "local")
  if ((!remote && !local) || typeof profiles !== "function") return unavailable()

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
      if (remote && !(route?.id && route.serverId === serverId)) return undefined
      const scope = draftScope(serverId, machineId, route)
      if (!scope) return undefined

      const value = draftValue(readProfile().profile, scope)
      const key = keys.get(scope) ?? randomUUID()
      keys.set(scope, key)
      loaded.set(key, { scope, revision: fingerprint(value) })
      return typeof value === "string" ? { key, text: value } : { key, ...value }
    } catch {
      return undefined
    }
  }

  function change(request) {
    try {
      if (!hasDraftFields(request)) return false
      const { key, text, attachments = [] } = request
      const draft = loaded.get(key)
      if (!draft || !validText(text) || !Array.isArray(attachments)) return false

      const { profile, save } = readProfile()
      const current = draftValue(profile, draft.scope)
      if (fingerprint(current) !== draft.revision) return false
      const value = attachments.length ? { text, attachments } : text
      const revision = fingerprint(value)
      if (draft.revision === revision) return true

      if (value === "") delete profile[draft.scope]
      else profile[draft.scope] = value
      if (current.attachments) {
        const retired = current.attachments.filter(
          (old) => !attachments.some((ref) => old.key === ref.key)
        )
        if (retired.length) profile.retired = [...(profile.retired ?? []), ...retired]
      }
      draftValue(profile, draft.scope)
      save()
      draft.revision = revision
      return true
    } catch {
      return false
    }
  }

  async function cleanup(remove) {
    try {
      const { profile, save } = readProfile()
      if (!profile.retired) return
      draftValue(profile, "")
      const batch = profile.retired.slice(-10)
      const removed = await remove(batch)
      const pending = profile.retired.filter((ref) => !removed.has(ref.key))
      if (pending.length) profile.retired = pending
      else delete profile.retired
      save()
    } catch {}
  }

  return { load, change, cleanup }
}

function unavailable() {
  return { load: () => undefined, change: () => false, cleanup: () => {} }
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

  if (route.botAgent) {
    const { owner, chain } = route.botAgent
    const parent = draftScope(serverId, machineId, { bot: owner })
    if (
      !parent ||
      !Array.isArray(chain) ||
      chain.length < 2 ||
      chain[0]?.id !== owner.session ||
      chain.at(-1)?.id !== route.id ||
      !chain.every((row) => validId(row.id) && row.serverId === serverId && stamp(row.createdAt))
    )
      return undefined
    const session = chain.at(-1)
    const {
      id,
      createdAt,
      projectId,
      projectCreated,
      workspaceId,
      workspaceCreated,
      checkout,
      checkoutCreated
    } = session
    if (!validId(projectId) || !stamp(projectCreated)) return undefined
    return hash(
      "sha256",
      JSON.stringify([
        serverId,
        machineId,
        "agent",
        id,
        createdAt,
        projectId,
        projectCreated,
        workspaceId,
        workspaceCreated,
        checkout,
        checkoutCreated
      ])
    )
  }
  const { id, createdAt, workspaceId, workspaceCreated } = route
  if (!validId(id) || !validId(workspaceId)) return undefined
  if (!stamp(createdAt) || !stamp(workspaceCreated)) return undefined

  const identity = [serverId, machineId, "chat", workspaceId, workspaceCreated, id, createdAt]
  return hash("sha256", JSON.stringify(identity))
}

function stamp(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
}

function fingerprint(value) {
  return hash("sha256", JSON.stringify(value))
}

function draftValue(profile, scope) {
  const keys = new Set()
  for (const [key, value] of Object.entries(profile)) {
    if (key === "retired") {
      if (!Array.isArray(value)) throw new Error("Invalid draft cleanup")
      for (const ref of value) {
        if (!draftReferences([ref]) || keys.has(ref.key))
          throw new Error("Invalid draft cleanup file")
        keys.add(ref.key)
      }
      continue
    }
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid draft key")
    if (value && validText(value)) continue
    if (
      !isProfileRecord(value) ||
      Object.keys(value).length !== 2 ||
      !validText(value.text) ||
      !draftReferences(value.attachments)
    )
      throw new Error("Invalid composer draft")
    for (const ref of value.attachments) {
      if (keys.has(ref.key)) throw new Error("Duplicate draft file")
      keys.add(ref.key)
    }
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
