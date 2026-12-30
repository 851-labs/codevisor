import { randomUUID } from "node:crypto"

import { isUuid } from "../../packages/db/src/ids.ts"
import { moveSection } from "./section-order.mjs"
import { workspaceSections } from "./sections.mjs"
import { isWorkspacePosition, workspacePositionBetween } from "./sidebar-positions.mjs"

const sectionLimit = 128
const positionLimit = 256
const sectionPrefix = "section:"
const memberPrefix = "member:"

export function sectionEdits(document, request) {
  const { action, key, workspace, title, anchor } = request
  const state = readSections(document)
  check([action, key, workspace, title, anchor].every((field) => typeof field === "string"))
  if (action === "create") return create(state, request)

  const ungroup = key === "list" && workspace !== ""
  check(ungroup || state.sections.has(key))
  if (workspace) return assign(state, request)
  if (action === "rename") {
    check(!anchor && validTitle(title))
    return update(state, key, "name", title)
  }

  check(!title)
  if (action === "delete") {
    check(!anchor)
    return remove(state, key)
  }
  return reorder(state, request)
}

function check(condition) {
  if (!condition) throw new Error("Invalid workspace section edit")
}

function validTitle(title) {
  return (
    title.length > 0 &&
    title.length <= 128 &&
    title.trim() === title &&
    !/[\p{Cc}\p{Cs}]/u.test(title)
  )
}

function readSections(document) {
  check(document?.namespace === "workspace-sections" && Array.isArray(document.entries))
  const keys = new Set()
  const sections = new Map()
  const members = new Map()
  for (const { key, value, deleted = false } of document.entries) {
    check(typeof key === "string" && key === key.toLowerCase() && !keys.has(key))
    check(typeof deleted === "boolean")
    keys.add(key)

    if (key.startsWith(sectionPrefix)) {
      check(isUuid(key.slice(sectionPrefix.length)))
      if (deleted) continue
      check(validPosition(value?.position))
      sections.set(key, value)
    } else {
      check(key.startsWith(memberPrefix) && isUuid(key.slice(memberPrefix.length)))
      if (deleted) continue
      check(typeof value?.section === "string" && isUuid(value.section))
      members.set(key, value)
    }
  }

  const order = workspaceSections([], document).sections.map(({ key }) => key)
  check(order.length === sections.size)
  return { keys, sections, members, order }
}

function validPosition(position) {
  return (
    typeof position === "string" &&
    position.length <= positionLimit &&
    isWorkspacePosition(position)
  )
}

function positionBetween(state, key, previous, next) {
  const lower = state.sections.get(previous)?.position
  const upper = state.sections.get(next)?.position
  const position = workspacePositionBetween(lower, upper, key.slice(sectionPrefix.length))
  check(validPosition(position))
  return position
}

function create(state, { key, workspace, title, anchor }) {
  check(!key && !anchor && validTitle(title) && state.order.length < sectionLimit)
  const target = sectionPrefix + randomUUID()
  check(!state.keys.has(target))
  for (const { section } of state.members.values()) {
    check(sectionPrefix + section.toLowerCase() !== target)
  }
  const position = positionBetween(state, target, state.order.at(-1))
  const edits = [{ key: target, value: { name: title, position } }]
  if (workspace) edits.push(...membershipEdits(state, workspace, target))
  return { key: target, edits }
}

function update(state, key, field, next) {
  const value = state.sections.get(key)
  if (value[field] === next) return { key, edits: [] }
  return { key, edits: [{ key, value: { ...value, [field]: next } }] }
}

function tombstone(key) {
  return { key, value: null, deleted: true }
}

function remove(state, key) {
  const edits = []
  for (const [member, value] of state.members) {
    if (sectionPrefix + value.section.toLowerCase() === key) edits.push(tombstone(member))
  }
  edits.push(tombstone(key))
  return { key, edits }
}

function reorder(state, request) {
  const { action, key, anchor } = request
  if (action === "up" || action === "down") check(!anchor)
  else check(action === "before" || action === "after")

  const next = { order: state.order }
  check(moveSection(next, state.order, request))
  const index = next.order.indexOf(key)
  if (state.order[index] === key) return { key, edits: [] }
  const position = positionBetween(state, key, next.order[index - 1], next.order[index + 1])
  return update(state, key, "position", position)
}

function membership(state, workspace) {
  check(isUuid(workspace))
  const value = state.members.get(memberPrefix + workspace.toLowerCase())
  if (!value) return "list"
  const key = sectionPrefix + value.section.toLowerCase()
  return state.sections.has(key) ? key : "list"
}

function membershipEdits(state, workspace, target) {
  if (membership(state, workspace) === target) return []
  const key = memberPrefix + workspace.toLowerCase()
  if (target === "list") return [tombstone(key)]
  const value = { ...state.members.get(key), section: target.slice(sectionPrefix.length) }
  return [{ key, value }]
}

function assign(state, { action, workspace, key, title, anchor }) {
  check(!title)
  if (action === "assign") check(!anchor)
  else {
    check(action === "before" || action === "after")
    check(workspace.toLowerCase() !== anchor.toLowerCase() && membership(state, anchor) === key)
  }
  return { key, edits: membershipEdits(state, workspace, key) }
}
