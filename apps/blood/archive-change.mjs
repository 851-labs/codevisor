import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { archiveTargets, checkArchive, checkIdle, ensure } from "./archive-check.mjs"
import { validId } from "./records.mjs"
import { display, unique } from "./workspaces.mjs"

const route = "@archive"
const prefix = route + ":"
const reviewLifetime = 120000

function decode(raw) {
  ensure(typeof raw === "string" && raw.startsWith(prefix) && raw.length <= 4096)
  const text = raw.slice(prefix.length)
  const data = JSON.parse(text)
  ensure(Object.keys(data).length === 4 && JSON.stringify(data) === text)
  ensure(validId(data.id) && typeof data.archived === "boolean")
  ensure(data.name && data.name === display(data.name))
  ensure(data.ticket === "" || validId(data.ticket))
  return data
}

function validReceipt(scope, result) {
  if (!scope.archived) return result?.workspaceId === scope.id && result.archived === true
  return (
    result?.id === scope.id &&
    result.isArchived === false &&
    result.serverId === scope.serverId &&
    result.projectId === scope.projectId &&
    result.createdAt === scope.createdAt
  )
}

async function perform(write, scope) {
  const path = "workspaces/" + encodeURIComponent(scope.id)
  try {
    let result
    if (scope.archived) result = await write("PATCH", path, { isArchived: false })
    else result = await write("POST", path + "/archive", {})
    return validReceipt(scope, result)
  } catch {
    return false
  }
}

async function outcome(options, target, check, receipt) {
  const { get, info, evidence, replace } = options
  const { scope, workspace, cursor } = check
  const { id, archived } = scope
  const listing = await get("navigation")
  const updated = archiveTargets(info, listing)(id)
  ensure(updated && updated.cursor > cursor && updated.archived === !archived)
  ensure(isDeepStrictEqual(updated.owner, target.owner))
  ensure(updated.name === scope.name && updated.project === target.project)
  const checkout = updated.checkout
  ensure(checkout.id === target.checkout.id && checkout.createdAt === target.checkout.createdAt)
  ensure((checkout.worktreeId ?? "") === scope.worktree)
  if (!archived || !scope.worktree) ensure(checkout.path === scope.root)
  let delivery = receipt ? "complete" : "unverified"
  if (archived && scope.worktree) {
    const events = await evidence(cursor, updated.cursor, workspace).catch(() => "unknown")
    if (events === "incomplete") delivery = "incomplete"
    else if (events !== "complete") delivery = "unverified"
  }
  const clear = receipt && !archived && options.retire
  const cleared = !clear || (await options.retire(updated))
  const changes = await replace(id, listing, !archived)
  if (!cleared) changes.pinned = undefined
  return { delivery, target: updated, ...changes }
}

export function workspaceArchive(options) {
  const { info, navigation, rows, write, clock = Date.now } = options
  const targets = new Map()
  const initial = archiveTargets(info, navigation)
  function offer(row, target) {
    if (!target?.supported || !info.name || display(info.name) !== info.name) return
    if (
      row.name !== target.name ||
      row.project !== target.project ||
      (row.archived ?? false) !== target.archived
    )
      return
    if (!Number.isSafeInteger(target.cursor) || target.cursor < 0 || !target.owner.location) return
    targets.set(row.id, target)
    row.archive_control = true
  }
  for (const row of unique(rows)) offer(row, initial(row.id))
  function register(row, listing) {
    if (!targets.has(row.id)) offer(row, archiveTargets(info, listing)(row.id))
  }
  let busy = false
  let pending
  const rejected = { route, ok: false, delivery: "rejected" }
  async function change(raw) {
    if (busy) return rejected
    busy = true
    const review = pending
    pending = undefined
    let attempted = false
    try {
      const request = decode(raw)
      const { id, name, archived, ticket } = request
      const target = targets.get(id)
      ensure(target && target.archived === archived)
      const response = { route, ok: true, key: id, name, archived }
      if (!ticket) {
        const { scope, storage, cursor } = await checkArchive(options, target, request)
        const token = randomUUID()
        pending = { scope, storage, cursor, token, time: clock() }
        return { ...response, ticket: token, worktree: !!scope.worktree, delivery: "review" }
      }
      ensure(
        write && review?.token === ticket && review.scope.id === id && review.scope.name === name
      )
      const fresh = () => {
        const elapsed = clock() - review.time
        return elapsed >= 0 && elapsed < reviewLifetime
      }
      ensure(fresh())
      await checkIdle(review.scope, write)
      const check = await checkArchive(options, target, request)
      ensure(fresh() && check.cursor >= review.cursor)
      ensure(
        isDeepStrictEqual(review.scope, check.scope) &&
          isDeepStrictEqual(review.storage, check.storage)
      )
      attempted = true
      const receipt = await perform(write, check.scope)
      const result = await outcome(options, target, check, receipt)
      targets.delete(id)
      offer(result.workspace, result.target)
      return {
        ...response,
        delivery: result.delivery,
        workspace: result.workspace,
        before: result.before,
        pinned: result.pinned,
        pin_error: !result.pinned
      }
    } catch {
      return attempted ? { route, ok: false, delivery: "unknown" } : rejected
    } finally {
      busy = false
    }
  }
  return { register, change }
}
