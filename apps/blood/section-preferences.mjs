import { hash } from "node:crypto"

import { isProfileRecord, localProfile } from "./local-profile.mjs"

const maxSections = 256
const maxMembers = 512
const maxTitleLength = 128
const localKey = /^section:local-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export function sectionPreferences(repo, scope) {
  if (!isDigest(scope)) throw new Error("Invalid section preferences scope")
  const readProfile = localProfile(repo, "workspace-sections")

  function load() {
    const { profile } = readProfile()
    return snapshot(scope, scopedRecord(profile, scope))
  }

  function save(previous) {
    if (!isProfileRecord(previous)) throw new Error("Invalid section preferences")
    const { revision } = previous
    if (!isDigest(revision)) throw new Error("Invalid section preferences revision")
    const next = snapshot(scope, previous)

    const { profile, save: commit } = readProfile()
    const stored = scopedRecord(profile, scope)
    const current = snapshot(scope, stored)
    if (current.revision !== revision) throw new Error("Stale section preferences revision")
    if (next.revision === revision) return next

    profile.scopes[scope] = updatedRecord(stored, next)
    commit()
    return next
  }

  return { load, save }
}

function scopedRecord(profile, scope) {
  if (!Object.hasOwn(profile, "scopes")) profile.scopes = {}
  if (!isProfileRecord(profile.scopes)) throw new Error("Invalid section preferences scopes")
  if (Object.hasOwn(profile.scopes, scope)) return profile.scopes[scope]
  return { created: [], titles: [], removed: [], order: [], members: [] }
}

function snapshot(scope, record) {
  if (!isProfileRecord(record)) throw new Error("Invalid section preferences")
  const changed = new Set()
  const normalized = {
    created: entries(record.created, createdSection, maxSections, changed),
    titles: entries(record.titles, titledSection, maxSections, changed),
    removed: entries(record.removed, sectionKey, maxSections, changed),
    order: entries(record.order, sectionKey, maxSections),
    members: entries(record.members, membership, maxMembers)
  }
  if (Object.hasOwn(record, "projectOrder")) {
    const projects = entries(record.projectOrder, projectKey, maxMembers)
    if (projects.length) normalized.projectOrder = projects
  }
  if (Object.hasOwn(record, "workspaceOrder")) {
    const order = entries(record.workspaceOrder, membership, maxMembers)
    if (order.length) normalized.workspaceOrder = order
  }
  const revision = hash("sha256", JSON.stringify([scope, normalized]))
  return { revision, ...normalized }
}

function entries(values, read, limit, seen = new Set()) {
  if (!Array.isArray(values)) throw new Error("Invalid section preferences array")
  if (values.length > limit) throw new Error("Too many section preference entries")

  const result = []
  for (const value of values) {
    const entry = read(value)
    const key = typeof entry === "string" ? entry : entry.key
    if (seen.has(key)) throw new Error("Duplicate section preference key")
    seen.add(key)
    result.push(entry)
  }
  return result
}

function createdSection(value) {
  const section = titledSection(value)
  if (!localKey.test(section.key)) throw new Error("Invalid local section key")
  return section
}

function titledSection(value) {
  if (!isProfileRecord(value)) throw new Error("Invalid titled section")
  const key = sectionKey(value.key)
  const { title } = value
  if (!validTitle(title)) throw new Error("Invalid section title")
  return { key, title }
}

function validTitle(title) {
  return (
    typeof title === "string" &&
    title.length > 0 &&
    title.length <= maxTitleLength &&
    title === title.trim() &&
    !/[\p{Cc}\p{Cs}]/u.test(title)
  )
}

function sectionKey(key) {
  const valid = typeof key === "string" && /^section:[a-z0-9_-]{1,128}$/.test(key)
  if (!valid) throw new Error("Invalid section key")
  return key
}

function projectKey(value) {
  if (!isDigest(value)) throw new Error("Invalid sidebar project")
  return value
}

function membership(value) {
  if (!isProfileRecord(value)) throw new Error("Invalid section membership")
  const { key, section } = value
  if (!isDigest(key)) throw new Error("Invalid section member key")
  if (section !== "list") sectionKey(section)
  return { key, section }
}

function isDigest(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
}

function updatedRecord(stored, next) {
  const record = {
    ...stored,
    created: preserveFields(stored.created, next.created),
    titles: preserveFields(stored.titles, next.titles),
    removed: next.removed,
    order: next.order,
    members: preserveFields(stored.members, next.members)
  }
  if (next.projectOrder) record.projectOrder = next.projectOrder
  else delete record.projectOrder
  if (next.workspaceOrder)
    record.workspaceOrder = preserveFields(stored.workspaceOrder ?? [], next.workspaceOrder)
  else delete record.workspaceOrder
  return record
}

function preserveFields(stored, next) {
  const byKey = new Map(stored.map((entry) => [entry.key, entry]))
  return next.map((entry) => ({ ...byKey.get(entry.key), ...entry }))
}
