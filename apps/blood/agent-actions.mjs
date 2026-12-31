import { isDeepStrictEqual } from "node:util"

import { botLabel } from "./bot-roster.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { unique } from "./workspaces.mjs"

const titleLimit = 256
const credentials =
  /\b(?:basic|bearer)\s+\S|(?:secret|authorization|password|token|api[ _-]?key)["']?\s*[:=]|-----BEGIN .*PRIVATE KEY/i
const opaque =
  /[\w-]{32,}|\b(?:gh[pousr]_|github_pat_|glpat-|sk-|xox[abprs]-|npm_|pypi-|AKIA|ASIA|AIza|eyJ[\w-]+\.)[\w-]+/i

export function agentActions({ get, write, inspect, reconciled }) {
  const pending = new Set()

  async function apply({ source, id, key }, operation) {
    ensure(typeof get === "function" && typeof write === "function")
    const current = () => inspect(source, id, key)
    const expected = structuredClone(await current())
    requireTarget(expected, id)
    const { session } = expected
    ensure(active(session))

    let verifiedCursor
    async function verify() {
      const listing = await get("navigation")
      const target = readTarget(listing, expected)
      requireCurrent(target, session)
      operation.checkScope?.(listing, target)

      const fresh = await current()
      requireTarget(fresh, id)
      requireSame(expected, fresh)
      requireCurrent(fresh.session, session)
      verifiedCursor = listing.eventCursor
    }

    const reply = await write(operation.method, operation.path, operation.body, verify)
    ensure(verifiedCursor !== undefined)
    operation.confirm(reply, session, expected.side)

    const listing = await get("navigation")
    ensure(listing.eventCursor >= verifiedCursor)
    operation.persisted(readTarget(listing, expected))
    reconciled?.(listing)
    return { ok: true, agent_id: id, ...operation.result }
  }

  return async function action(input) {
    try {
      const request = { ...input }
      const operation = plan(request)
      const target = request.id.toLowerCase()
      ensure(!pending.has(target))
      pending.add(target)
      try {
        return await apply(request, operation)
      } finally {
        pending.delete(target)
      }
    } catch {
      return { ok: false }
    }
  }
}

function ensure(condition) {
  if (!condition) throw new Error("Agent unavailable")
}

function plan(request) {
  const { id, source, key, op } = request
  ensure(validId(id) && validId(source) && validId(key))
  ensure(id.toLowerCase() !== source.toLowerCase())
  ensure(Object.keys(request).length === 5)
  if (op === "rename") return rename(id, titleFor(request.name))
  ensure(op === "archive" && request.confirmed === true)
  return archive(id)
}

function titleFor(name) {
  ensure(typeof name === "string" && name.length <= titleLimit)
  ensure(!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name))
  const title = name.trim()
  const text = title.normalize("NFKC")
  ensure(title && botLabel(text) && !hasHiddenTag(text))
  ensure(!credentials.test(text) && !opaque.test(text) && !/[/\\]|%[a-f\d]{2}/i.test(text))
  return title
}

function rename(id, title) {
  function persisted(row) {
    ensure(active(row) && row.title === title)
  }

  return {
    method: "PATCH",
    path: "sessions/" + id,
    body: { title, titleIntent: "rename" },
    confirm(reply, session, side) {
      requireSession(reply, side)
      ensure(sameSession(session, reply))
      persisted(reply)
    },
    persisted,
    result: { agent_name: title }
  }
}

function archive(id) {
  return {
    method: "POST",
    path: "agents/" + id + "/archive",
    body: {},
    checkScope: checkArchiveScope,
    confirm(reply) {
      ensure(isDeepStrictEqual(reply, { agentId: id, archived: true }))
    },
    persisted(row) {
      ensure(row.isArchived === true)
      ensure(row.archivedAt === undefined || timestamp(row.archivedAt))
    },
    result: { agent_archived: true }
  }
}

function active(row) {
  return (row.isArchived === undefined || row.isArchived === false) && row.archivedAt == null
}

function requireCurrent(row, expected) {
  ensure(active(row) && row.title === expected.title)
}

function restricted(row) {
  return (
    row?.redacted ||
    row?.isRedacted ||
    row?.sensitive ||
    row?.isSensitive ||
    row?.confidential ||
    row?.isConfidential ||
    row?.stale ||
    row?.isStale
  )
}

function requireVisible(row) {
  ensure(publicSource(row))
  ensure(![row, row.meta, row._meta, row.metadata].some(restricted))
}

function requirePublic(row) {
  const { origin, ...fields } = row
  ensure(origin === undefined || origin === "codevisor" || origin === "imported")
  requireVisible(fields)
  ensure(validId(row.id) && timestamp(row.createdAt))
  ensure(!row.deleted && !row.isDeleted && row.deletedAt == null && row.retiredAt == null)
  ensure(!row.disabled && !row.blocked && row.enabled !== false && row.isActive !== false)
  ensure(!row.isSandbox && !row.isRunner && row.sandboxId == null && row.runnerId == null)
}

function requireSession(session, side) {
  requirePublic(session)
  ensure(validId(session.serverId) && validId(session.projectId))
  ensure(session.latestBotMessage == null)
  if (side) {
    ensure(validId(side.id) && validId(side.main) && validId(side.pane))
    ensure(timestamp(side.created) && timestamp(side.paneCreated))
    ensure(session.workspaceId === side.id && !matches(side.main, session.id))
  } else ensure(session.workspaceId == null)
  ensure(session.isDetached === undefined || session.isDetached === false)
  ensure(typeof session.title === "string")
}

function requireTarget({ session, project, side }, id) {
  requireSession(session, side)
  ensure(session.id === id)
  requirePublic(project)
  ensure(active(project) && !project.isBot && project.id === session.projectId)
  ensure(project.serverId === undefined || project.serverId === session.serverId)
}

const identity = [
  "id",
  "createdAt",
  "serverId",
  "machineId",
  "projectId",
  "origin",
  "workspaceId",
  "checkoutId",
  "cwd",
  "worktreeName",
  "harnessId",
  "harnessAccountId",
  "agentSessionId",
  "createdBy",
  "createdByAgentId",
  "createdByAgentMachineId",
  "forkedFromAgentId",
  "forkedFromAgentMachineId"
]

function sameSession(expected, session) {
  return identity.every((field) => expected[field] === session[field])
}

function requireSame(expected, fresh) {
  ensure(sameSession(expected.session, fresh.session))
  ensure(
    isDeepStrictEqual(expected.project, fresh.project) &&
      isDeepStrictEqual(expected.side, fresh.side)
  )
}

function matches(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

function exact(rows, id) {
  ensure(Array.isArray(rows))
  const found = rows.filter((row) => matches(row.id, id))
  ensure(found.length === 1 && found[0].id === id)
  return found[0]
}

function readTarget(listing, expected) {
  requireVisible(listing)
  ensure(!listing.hasMore && !listing.hasNewer && listing.deleted === undefined)
  ensure(Number.isSafeInteger(listing.eventCursor) && listing.eventCursor >= 0)
  ensure(listing.serverId === undefined || listing.serverId === expected.session.serverId)
  const { id, projectId } = expected.session
  const session = exact(listing.sessions, id)
  const project = exact(listing.projects, projectId)
  const { side } = expected
  requireTarget({ session, project, side }, id)
  requireSame(expected, { session, project, side })
  ensure(!listing.workspaces.some((row) => matches(row.mainSessionId, id)))
  const linked = listing.panes.filter((row) => matches(row.resourceId, id))
  if (side) {
    const host = exact(listing.workspaces, side.id)
    requirePublic(host)
    ensure(active(host) && host.mainSessionId === side.main && host.createdAt === side.created)
    ensure(host.projectId === projectId && host.serverId === session.serverId)
    if (active(session)) {
      const pane = exact(listing.panes, side.pane)
      requirePublic(pane)
      ensure(linked.length === 1 && linked[0] === pane && pane.resourceId === id)
      ensure(pane.workspaceId === host.id && pane.createdAt === side.paneCreated)
      ensure(
        pane.resourceKind === "session" &&
          pane.providerId === "codevisor" &&
          pane.paneType === "chat"
      )
      ensure(pane.resourceServerId == null || pane.resourceServerId === session.serverId)
    } else ensure(linked.length === 0)
  } else ensure(linked.length === 0)
  return session
}

function ownedChildren(listing, serverId) {
  const children = new Map()
  for (const row of listing.sessions) {
    if (row.isDetached === true || row.createdByAgentMachineId !== serverId) continue
    if (!validId(row.createdByAgentId)) continue
    const parent = row.createdByAgentId.toLowerCase()
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(row)
  }
  return children
}

function checkArchiveScope(listing, target) {
  const children = ownedChildren(listing, target.serverId)
  const projects = new Map(unique(listing.projects).map((row) => [row.id, row]))
  const owners = new Set([target.id.toLowerCase()])
  for (const owner of owners) {
    for (const child of children.get(owner) ?? []) {
      ensure(child.workspaceId == null)
      if (child.isArchived === true) continue
      requireTarget({ session: child, project: projects.get(child.projectId) }, child.id)
      ensure(active(child))
      ensure(child.serverId === target.serverId && !owners.has(child.id.toLowerCase()))
      owners.add(child.id.toLowerCase())
    }
  }
}
