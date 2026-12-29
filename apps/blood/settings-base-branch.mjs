import { isDeepStrictEqual } from "node:util"

import { localProjectGroups } from "./project-choices.mjs"
import { validId } from "./records.mjs"
import { safeProjectPath, settingsProjects } from "./settings-projects.mjs"

const legacyBase = { remote: "origin", branch: "main" }
const pageSize = 20
const labelLimit = 512
const fetchNote = "Git may contact remotes and prune stale remote-tracking branches."
const changed = "The project changed. Refresh Projects and try again."

export async function branchPanel({ get, info, write }) {
  const read = navigationReader(get, info)

  async function projects() {
    const listing = await read()
    const groups = localProjectGroups(info, listing)
    const choices = groups.map(({ choice }) => choice)
    const verify = settingsProjects(info, listing, choices)
    const byId = new Map(groups.map((group) => [group.choice.id, group]))
    const context = { read, verify, info, get, write, back: projects }
    const rows = []

    for (const row of verify(listing)) {
      const group = byId.get(row.id)
      if (!group.choice.git) continue
      rows.push(projectRow(context, group, row))
    }
    return projectPage(rows, typeof write === "function")
  }

  return projects()
}

function navigationReader(get, info) {
  const { id, machineId } = info ?? {}
  let cursor = 0

  function local() {
    return (
      info?.kind === "local" &&
      validId(id) &&
      validId(machineId) &&
      info.id === id &&
      info.machineId === machineId
    )
  }

  return async () => {
    if (!local()) throw new Error(changed)
    const listing = await get("navigation")
    if (!local() || !Array.isArray(listing?.projects) || listing.deleted !== undefined)
      throw new Error(changed)
    if (!Number.isSafeInteger(listing.eventCursor) || listing.eventCursor < cursor)
      throw new Error(changed)
    cursor = listing.eventCursor
    return listing
  }
}

function gitTargets(group) {
  return group.members
    .filter((member) => member.git)
    .toSorted(memberOrder)
    .map(({ project, checkout }) => ({
      project: projectRecord(project),
      checkoutId: checkout?.id,
      checkoutCreated: checkout?.createdAt
    }))
}

function projectRecord(project) {
  const locations = project.locations.toSorted((left, right) =>
    left.id.localeCompare(right.id, "en")
  )
  return { ...project, locations }
}

function memberOrder(left, right) {
  if (left.created !== right.created) return left.created - right.created
  return left.id.toUpperCase() < right.id.toUpperCase() ? -1 : 1
}

function projectScope({ read, verify, info, get, write, back }, group, detail) {
  const { name, id } = group.choice
  const targets = structuredClone(gitTargets(group))
  const label = detail && detail.length <= labelLimit ? `“${name}” (${detail})` : `“${name}”`

  async function check() {
    const listing = await read()
    if (!verify(listing).some((item) => item.id === id)) throw new Error(changed)
    const fresh = localProjectGroups(info, listing).find(({ choice }) => choice.id === id)
    if (!fresh || !isDeepStrictEqual(gitTargets(fresh), targets)) throw new Error(changed)
  }

  return { name, label, targets, check, get, write, back }
}

function projectPage(rows, editable) {
  const group = { title: "Local Git Projects", rows }
  if (!rows.length) group.note = "No local Git projects available."
  const note = editable
    ? "New worktrees start from the base branch. " + fetchNote
    : "Read-only. Open an interactive connection to fetch branches or change the base branch."
  return { title: "Base Branch", note, groups: [group] }
}

function projectRow(context, group, row) {
  const detail = row.repository || row.locations[0] || ""
  const scope = projectScope(context, group, detail)
  const { name, targets, write } = scope
  const value = currentBranch(targets) || "Unavailable"
  const project = { title: name, value, detail: detail.length <= 2048 ? detail : "" }
  if (typeof write === "function") project.actions = [loadAction(scope, "Branches")]
  return project
}

function currentBranch(targets) {
  const saved = targets.find(({ project }) => project.worktreeBase != null)
  return branchName(saved?.project.worktreeBase ?? legacyBase)
}

function branchName(base) {
  const { remote, branch } = base ?? {}
  if (typeof remote !== "string" || typeof branch !== "string" || branch === "HEAD") return ""
  const name = remote + "/" + branch
  if (Buffer.byteLength(name) > labelLimit || !safeProjectPath("/refs/remotes/" + name)) return ""
  if (!refPart(remote) || !branch.split("/").every(refPart)) return ""
  return name
}

function refPart(part) {
  if (part.includes("..") || part.endsWith(".") || part.endsWith(".lock")) return false
  return /^[\p{L}\p{N}_+][\p{L}\p{M}\p{N}._+-]*$/u.test(part)
}

function loadAction(scope, title, query = "") {
  return {
    title,
    confirm: `Load remote branches for ${scope.label}? ${fetchNote}`,
    change: async () => branchPage(scope, await fetchBranches(scope), query)
  }
}

async function fetchBranches({ get, check, targets }) {
  const branches = new Map()
  let incomplete = false
  await check()
  for (const { project } of targets) {
    const entries = await remoteBranches(get, project.id)
    await check()
    if (!mergeBranches(branches, entries)) incomplete = true
  }
  return { branches, incomplete }
}

async function remoteBranches(get, id) {
  try {
    return await get("projects/" + id + "/git/branches")
  } catch {
    return undefined
  }
}

function mergeBranches(branches, entries) {
  if (!Array.isArray(entries)) return false
  const first = !branches.size
  let complete = true
  for (const entry of entries) {
    const name = branchName(entry)
    if (!name || typeof entry.isDefault !== "boolean") {
      complete = false
      continue
    }
    if (branches.has(name)) continue
    const { remote, branch } = entry
    branches.set(name, { name, base: { remote, branch }, isDefault: first && entry.isDefault })
  }
  return complete
}

function branchPage(scope, listing, query = "", offset = 0, message) {
  const { branches } = listing
  const current = currentBranch(scope.targets)
  const search = query.toLowerCase()
  const matches = [...branches.values()].filter(({ name }) => name.toLowerCase().includes(search))
  const show = (start) => branchPage(scope, listing, query, start)
  const rows = matches
    .slice(offset, offset + pageSize)
    .map((item) => branchRow(scope, item, current, query))
  const actions = [
    { title: "Search", run: (values) => branchPage(scope, listing, values.query.trim()) }
  ]
  if (query) actions.push({ title: "Clear", run: () => branchPage(scope, listing) })
  if (offset + pageSize < matches.length)
    actions.push({ title: "More", run: () => show(offset + pageSize) })
  actions.push(loadAction(scope, "Reload Branches", query))
  return {
    title: "Base Branch",
    note: message,
    groups: [
      { title: scope.name, rows: [currentRow(scope.targets, current, listing)] },
      { title: "Remote branches", rows, note: resultsNote(listing, matches.length, offset) }
    ],
    fields: [
      { title: "Search branches", key: "query", value: query, placeholder: "Remote or branch" }
    ],
    actions,
    back: offset ? () => show(offset - pageSize) : scope.back
  }
}

function currentRow(targets, current, { branches, incomplete }) {
  const details = []
  if (current && !branches.has(current)) details.push("Unavailable.")
  if (targets.every(({ project }) => project.worktreeBase == null))
    details.push("No base branch is set. Codevisor tries origin/main for new worktrees.")
  if (mixedBases(targets)) details.push("Base branches differ across local checkouts.")
  if (incomplete) details.push("Some branches couldn’t be loaded. Try reloading.")
  return { title: current || "Unavailable", value: "Current", detail: details.join(" ") }
}

function mixedBases(targets) {
  const first = targets[0].project.worktreeBase ?? legacyBase
  return targets.some(
    ({ project }) => !isDeepStrictEqual(project.worktreeBase ?? legacyBase, first)
  )
}

function resultsNote({ branches, incomplete }, count, start) {
  if (!branches.size) return incomplete ? "Remote branches unavailable." : "No remote branches."
  if (!count) return "No matching branches."
  if (count > pageSize) return `${start + 1}–${Math.min(count, start + pageSize)} of ${count}`
  return ""
}

function branchRow(scope, item, current, query) {
  const { name, isDefault } = item
  const row = { title: name, value: isDefault ? "Default" : "" }
  if (name === current && !mixedBases(scope.targets)) return row
  const count = scope.targets.length
  const where = count === 1 ? "on this machine" : `in all ${count} local Git checkouts`
  row.actions = [
    {
      title: "Set Base",
      confirm: `Use ${name} for new worktrees in ${scope.label} ${where}? Codevisor will recheck the branch. ${fetchNote}`,
      change: () => save(scope, name, query)
    }
  ]
  return row
}

async function save(scope, name, query) {
  const listing = await fetchBranches(scope)
  const selected = listing.branches.get(name)
  if (!selected)
    return branchPage(scope, listing, query, 0, "Branch unavailable. No changes were made.")

  const worktreeBase = selected.base
  for (const target of scope.targets) {
    const { project } = target
    if (isDeepStrictEqual(project.worktreeBase, worktreeBase)) continue
    const expected = { ...project, worktreeBase }
    const receipt = await scope.write("PATCH", "projects/" + project.id, { worktreeBase }, 200)
    if (!isDeepStrictEqual(projectRecord(receipt), expected)) throw new Error(changed)
    target.project = expected
    await scope.check()
  }
  return branchPage(scope, listing, query, 0, "Saved. New worktrees will use " + name + ".")
}
