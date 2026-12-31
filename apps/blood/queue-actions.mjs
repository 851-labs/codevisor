import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { queueText } from "./conversation.mjs"
import { accepted, checkoutIdentity } from "./delivery-rules.mjs"
import { plainPrompt, requireFiles } from "./prompt-input.mjs"
import { promptSnapshot, queueLimit } from "./prompt-queue.mjs"
import {
  editableFiles,
  forgetMissing,
  originals,
  prepareEdit,
  queueSelection
} from "./queue-files.mjs"
import { timestamp, validId } from "./records.mjs"
import { runningTurn } from "./running-turn.mjs"
import { MissingAttachment } from "./upload-rules.mjs"

const failure = (reason) => ({ route: "@queue", ok: false, reason })

export function queueActions({ routes, delivery, check, verify, write, supportsSteering, files }) {
  const offered = new Map()
  const active = new Set()
  const recent = new WeakMap()

  function offer(route, navigation, page, queue, visible) {
    const id = route.id
    if (routes.get(id) !== route || active.has(id)) return undefined
    const previous = offered.get(id)
    offered.delete(id)
    if (!queue?.length || queue.length > queueLimit || visible.prompts?.length !== queue.length)
      return undefined
    const turn = runningTurn(route, navigation, page)
    if (!turn || page.pendingQuestion || !delivery.currentSnapshot(route, page)) return undefined
    let checkout
    try {
      checkout = checkoutIdentity(route.root, route)
    } catch {
      return undefined
    }
    const steering = supportsSteering(page.session)
    if (
      previous?.route === route &&
      previous.turn === turn &&
      previous.steering === steering &&
      isDeepStrictEqual(previous.owner, route) &&
      isDeepStrictEqual(previous.checkout, checkout) &&
      isDeepStrictEqual(previous.queue, queue)
    ) {
      previous.cursor = page.eventCursor
      offered.set(id, previous)
      return previous.wire
    }
    const prior = recent.get(route)
    const unchanged =
      prior?.turn === turn &&
      isDeepStrictEqual(prior.owner, route) &&
      isDeepStrictEqual(prior.checkout, checkout)
    const editable = queue.filter(canEdit).map((item) => {
      const old = unchanged && prior.queue.find((row) => row.id === item.id)
      const previousEdit =
        old &&
        isDeepStrictEqual(old, item) &&
        prior.wire.queue_edits.find((row) => row.id === item.id)
      const complete = visible.prompts.some((row) => row.id === item.id && row.text === item.text)
      return { id: item.id, version: previousEdit?.version ?? randomUUID(), complete }
    })
    const wire = { queue_action: randomUUID(), queue_edits: editable, queue_steering: steering }
    const entry = {
      route,
      owner: { ...route },
      turn,
      checkout,
      queue: structuredClone(queue),
      steering,
      cursor: page.eventCursor,
      wire
    }
    recent.set(route, entry)
    offered.set(id, entry)
    return wire
  }

  function validate(entry, page, { navigation, queue }) {
    const { route } = entry
    verify(route, navigation, page)
    if (
      !isDeepStrictEqual(entry.owner, route) ||
      page.pendingQuestion ||
      page.eventCursor < entry.cursor ||
      !isDeepStrictEqual(entry.checkout, checkoutIdentity(route.root, route)) ||
      runningTurn(route, navigation, page) !== entry.turn ||
      supportsSteering(page.session) !== entry.steering ||
      !isDeepStrictEqual(entry.queue, promptSnapshot(page, queue))
    )
      throw new Error("Queue changed")
    entry.cursor = page.eventCursor
  }

  async function apply(request) {
    const id = request?.session
    const entry = offered.get(id)
    if (!entry || active.has(id) || request.ticket !== entry.wire.queue_action)
      return failure("changed")
    const plan = operation(entry, request, files)
    if (!plan) return failure("rejected")
    offered.delete(id)
    active.add(id)
    let dispatched = false
    try {
      const snapshot = await check(entry.route)
      validate(entry, snapshot.page, snapshot)
      if (plan.action === "open") {
        offered.set(id, entry)
        const reply = {
          route: "@queue",
          ok: true,
          ticket: entry.wire.queue_action,
          queue_text: plan.row.text
        }
        if (plan.row.attachments?.length) {
          reply.queue_files = originals(entry, plan.row)
          if (delivery.ownsQueued(entry.route, plan.row, snapshot.page)) reply.queue_owned = true
        }
        return reply
      }
      if (plan.selection?.changed) {
        try {
          await prepareEdit(plan, files)
        } catch {
          return failure("upload")
        }
      }
      const result = await write(plan.method, plan.path, plan.body, (page, fresh) => {
        validate(entry, page, fresh)
        if (plan.selection) requireFiles(files, plan.selection.added)
        dispatched = true
      })
      if (!confirmed(entry, plan, result)) return failure("unconfirmed")
      if (plan.action === "edit" || plan.action === "delete") {
        const latest = await check(entry.route)
        const { page, queue, navigation } = latest
        const rows = promptSnapshot(page, queue)
        if (
          !rows ||
          page.eventCursor < entry.cursor ||
          !isDeepStrictEqual(entry.owner, entry.route) ||
          !isDeepStrictEqual(entry.checkout, checkoutIdentity(entry.route.root, entry.route))
        )
          return failure("unconfirmed")
        const observed = rows.find((row) => row.id === plan.row.id)
        if (plan.action === "delete") {
          if (
            observed ||
            runningTurn(entry.route, navigation, page) !== entry.turn ||
            page.items.some((item) => item.messageId?.toLowerCase() === plan.row.id.toLowerCase())
          )
            return failure("unconfirmed")
        } else if (!isDeepStrictEqual(observed, result)) return failure("unconfirmed")
      }
      const owned = delivery.queueChanged(entry.route, plan, result, snapshot.page)
      const reply = { route: "@queue", ok: true, ticket: entry.wire.queue_action }
      if (plan.action === "now") reply.delivered = result.delivered
      if (plan.action === "edit") {
        const version = randomUUID()
        const queue = entry.queue.map((item) =>
          item === plan.row ? structuredClone(result) : item
        )
        const edits = entry.wire.queue_edits.map((row) =>
          row.id === plan.row.id ? { id: row.id, version } : row
        )
        recent.set(entry.route, { ...entry, queue, wire: { ...entry.wire, queue_edits: edits } })
        reply.queue_version = version
        if (owned) reply.queue_owned = true
      }
      return reply
    } catch (error) {
      if (dispatched && error instanceof MissingAttachment) {
        forgetMissing(plan, files, error.fileId)
        return failure("rejected")
      }
      if (error?.status === 409) return failure("busy")
      return failure(dispatched ? "unconfirmed" : "changed")
    } finally {
      active.delete(id)
    }
  }

  return { offer, apply }
}

function canEdit(item) {
  return !item.steered && editableFiles(item) && editableText(item, item.attachments?.length ?? 0)
}

function editableText(item, count) {
  if (typeof item.text !== "string" || item.text !== queueText(item)) return false
  return plainPrompt(item.text) || (item.text === "" && count > 0)
}

function fields(request, ...extra) {
  const keys = ["session", "ticket", "action", ...extra]
  return (
    keys.length === Object.keys(request).length && keys.every((key) => Object.hasOwn(request, key))
  )
}

function operation(entry, request, files) {
  const { action, item, text, order } = request
  const base = "sessions/" + entry.route.id + "/queue"
  if (action === "order") {
    if (!fields(request, "order") || !Array.isArray(order)) return undefined
    const pending = entry.queue.filter((row) => !row.steered)
    const rows = new Map(pending.map((row) => [row.id, row]))
    if (
      order.length !== pending.length ||
      new Set(order).size !== order.length ||
      !order.every((id) => rows.has(id)) ||
      order.every((id, index) => id === pending[index].id)
    )
      return undefined
    const expected = [
      ...entry.queue.filter((row) => row.steered),
      ...order.map((id) => rows.get(id))
    ]
    return { action, method: "PATCH", path: base, body: { queueItemIds: [...order] }, expected }
  }
  if (!validId(item)) return undefined
  const row = entry.queue.find((record) => record.id === item)
  if (!row) return undefined
  const path = base + "/" + item
  if (action === "edit") {
    const explicit = Object.hasOwn(request, "files")
    if (
      !(explicit ? fields(request, "item", "text", "files") : fields(request, "item", "text")) ||
      !canEdit(row)
    )
      return undefined
    const selection = explicit ? queueSelection(entry, row, request.files, files) : undefined
    if (explicit && !selection) return undefined
    const count = selection
      ? selection.kept.length + selection.added.length
      : (row.attachments?.length ?? 0)
    if ((text === row.text && !selection?.changed) || !editableText({ ...row, text }, count))
      return undefined
    return { action, row, method: "PATCH", path, body: { text }, selection }
  }
  if (!fields(request, "item")) return undefined
  if (action === "open" && canEdit(row)) return { action, row }
  if (action === "delete") return { action, row, method: "DELETE", path }
  if (action === "now" && (row.steered || entry.steering))
    return { action, row, method: "POST", path: path + "/send-now", body: {} }
  return undefined
}

function confirmed(entry, plan, result) {
  switch (plan.action) {
    case "order":
      return isDeepStrictEqual(plan.expected, result)
    case "now":
      return accepted(result, entry.route.id, plan.row.id)
    case "delete":
      return result === undefined
    case "edit": {
      const expected = { ...plan.row, ...plan.body, updatedAt: result?.updatedAt }
      if (plan.body.attachments?.length === 0) delete expected.attachments
      return (
        timestamp(result?.updatedAt) &&
        Date.parse(result.updatedAt) >= Date.parse(plan.row.updatedAt) &&
        isDeepStrictEqual(result, expected)
      )
    }
    default:
      return false
  }
}
