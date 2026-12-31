import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { forkMarker, publicSource, userFork } from "./conversation-visibility.mjs"
import { publicSnapshot, verifiedSession } from "./conversation.mjs"
import {
  agentStatus,
  chatMembership,
  checkoutIdentity,
  destination,
  directChat
} from "./delivery-rules.mjs"
import { promptSnapshot } from "./prompt-queue.mjs"
import { validId } from "./records.mjs"

const failure = (reason) => ({ route: "@fork", ok: false, reason })

function mainWorkspace(navigation, route) {
  return (
    navigation.workspaces.find((row) => row.id === route.workspaceId)?.mainSessionId === route.id
  )
}

function localOwner(row) {
  const { origin, ...session } = row
  return (
    origin === "codevisor" &&
    publicSource(session) &&
    !session.isRunner &&
    !session.isSandbox &&
    session.sandboxId == null &&
    session.botId == null
  )
}

function cursor(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function forkSource(route, navigation, page, queue) {
  const skills = page.skills
  if (
    !publicSource(skills) ||
    !Array.isArray(skills.commands) ||
    !skills.commands.includes("fork") ||
    !skills.commands.every((c) => typeof c === "string")
  )
    return undefined
  if (
    !cursor(page.eventCursor) ||
    !cursor(navigation.eventCursor) ||
    !promptSnapshot(page, queue) ||
    queue.length ||
    page.pendingQuestion
  )
    return undefined
  const target = destination(route, navigation, page)
  if (!target || !mainWorkspace(navigation, route)) return undefined
  const summary = navigation.sessions.find((row) => row.id === route.id)
  if (!localOwner(summary) || !localOwner(page.session)) return undefined
  const { id, sequence, revision } = page.items.at(-1)
  return {
    owner: { ...route },
    target,
    account: page.session.harnessAccountId,
    checkout: checkoutIdentity(route.root, route),
    cursor: page.eventCursor,
    tail: { id, sequence, revision }
  }
}

function matches(source, row) {
  return (
    userFork(row) &&
    localOwner(row) &&
    row.forkedFromAgentId === source.owner.id &&
    row.serverId === source.owner.serverId &&
    row.projectId === source.owner.projectId &&
    row.checkoutId === source.owner.checkout &&
    row.cwd === source.owner.root &&
    row.worktreeName === (source.target.worktreeName ?? undefined) &&
    row.harnessId === source.target.harnessId &&
    row.harnessAccountId === source.account &&
    validId(row.agentSessionId) &&
    row.agentSessionId !== source.target.agentSessionId
  )
}

function unused(id, rows) {
  return validId(id) && !rows.some((row) => row.id.toLowerCase() === id.toLowerCase())
}

function verifiedFork(source, receipt, route, { navigation, page }) {
  if (
    !route ||
    route.workspaceId !== receipt.workspaceId ||
    route.createdAt !== receipt.createdAt ||
    !mainWorkspace(navigation, route) ||
    !cursor(navigation.eventCursor)
  )
    return false
  const member = chatMembership(route, navigation)
  if (!member) return false
  const { summary, checkout } = member
  const session = verifiedSession(route, page)
  if (
    ![summary, session].every(
      (row) =>
        matches(source, row) &&
        directChat(route, checkout, row) &&
        row.agentSessionId === receipt.agentSessionId
    )
  )
    return false
  if (
    agentStatus(summary, session, navigation.sessions) !== "current" ||
    !isDeepStrictEqual(checkoutIdentity(route.root, route), source.checkout)
  )
    return false
  const tail = page.items.at(-1)
  return (
    tail?.sequence === source.tail.sequence + 1 &&
    forkMarker(tail) &&
    publicSnapshot(page, page.items.length - 1)
  )
}

export function forkActions({
  routes,
  delivery,
  check,
  verify,
  checkedChat,
  write,
  project,
  register
}) {
  const entries = new WeakMap()
  const busy = new Set()

  function offer(route, navigation, page, queue, ticket) {
    const previous = entries.get(route)
    entries.delete(route)
    if (
      !ticket ||
      busy.has(route.id) ||
      routes.get(route.id) !== route ||
      !delivery.currentSnapshot(route, page)
    )
      return undefined
    try {
      const source = forkSource(route, navigation, page, queue)
      if (!source) return undefined
      const key =
        previous && isDeepStrictEqual(previous.source, source) ? previous.key : randomUUID()
      entries.set(route, { source, key, through: navigation.eventCursor })
      return { fork_ticket: key }
    } catch {
      return undefined
    }
  }

  async function apply(request) {
    const route = routes.get(request?.session)
    const entry = entries.get(route)
    if (
      !entry ||
      entry.key !== request.ticket ||
      Object.keys(request).length !== 2 ||
      busy.has(route.id)
    )
      return failure("changed")
    entries.delete(route)
    busy.add(route.id)
    const { source } = entry
    let sent
    function validate(page, { navigation, queue }) {
      verify(route, navigation, page)
      if (
        navigation.eventCursor < entry.through ||
        !delivery.currentSnapshot(route, page) ||
        !isDeepStrictEqual(forkSource(route, navigation, page, queue), source)
      )
        throw new Error("Fork source changed")
      entry.through = navigation.eventCursor
    }
    try {
      const fresh = await check(route)
      validate(fresh.page, fresh)
      const receipt = await write(
        "POST",
        "sessions/" + route.id + "/fork",
        undefined,
        (page, state) => {
          validate(page, state)
          sent = state.navigation
        }
      )
      if (
        !sent ||
        !matches(source, receipt) ||
        !unused(receipt.id, sent.sessions) ||
        !unused(receipt.workspaceId, sent.workspaces) ||
        routes.has(receipt.id)
      )
        return failure("unconfirmed")
      const state = await checkedChat(receipt.id)
      const listing = state.navigation
      if (
        listing.eventCursor < entry.through ||
        routes.get(route.id) !== route ||
        !verifiedFork(source, receipt, project(listing).routes.get(receipt.id), state)
      )
        return failure("unconfirmed")
      const { workspace, before } = register(
        {
          session: receipt.id,
          workspace: receipt.workspaceId,
          project: source.owner.projectId,
          path: source.owner.root
        },
        listing
      )
      return { route: "@fork", ok: true, ticket: entry.key, workspace, before }
    } catch {
      return failure(sent ? "unconfirmed" : "changed")
    } finally {
      busy.delete(route.id)
    }
  }
  return { offer, apply }
}
