import { isDeepStrictEqual } from "node:util"

import { localProjectGroups } from "./project-choices.mjs"
import { validId } from "./records.mjs"
import { refPart, safeProjectPath, settingsProjects } from "./settings-projects.mjs"

const legacyBase = { remote: "origin", branch: "main" }
const pageSize = 20
const labelLimit = 512
const fetchNote = "Git may contact remotes and prune stale remote-tracking branches."
const changed = "The project changed. Refresh Projects and try again."

export async function branchPanel({ get, info, write, project, updateBase }) {
  if (project !== undefined && !validId(project)) throw new Error(changed)
  const read = navigationReader(get, info)

  async function projects() {
    const listing = await read()
    const groups = localProjectGroups(info, listing)
    const choices = groups.map(({ choice }) => choice)
    const verify = settingsProjects(info, listing, choices)
    const context = { read, verify, info, get, write, updateBase }
    const byId = new Map(groups.map((group) => [group.choice.id, group]))
    const verified = verify(listing)

    if (project !== undefined) {
      const group = byId.get(project)
      const row = verified.find(({ id }) => id === project)
      if (!row || !group?.choice.git) throw new Error(changed)
      return projectRoot(projectScope(context, group, row))
    }

    const root = { ...context, back: projects }
    const rows = verified
      .filter((row) => byId.get(row.id).choice.git)
      .map((row) => projectRow(projectScope(root, byId.get(row.id), row)))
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

function projectScope({ read, verify, info, get, write, back, updateBase }, group, row) {
  const { name, id } = group.choice
  const detail = row.repository || row.locations[0] || ""
  const targets = structuredClone(gitTargets(group))
  const label = detail && detail.length <= labelLimit ? `“${name}” (${detail})` : `“${name}”`

  async function check() {
    const listing = await read()
    if (!verify(listing).some((item) => item.id === id)) throw new Error(changed)
    const fresh = localProjectGroups(info, listing).find(({ choice }) => choice.id === id)
    if (!fresh || !isDeepStrictEqual(gitTargets(fresh), targets)) throw new Error(changed)
    return listing
  }

  return { id, name, label, detail, targets, check, get, write, back, updateBase }
}

function projectNote(editable) {
  return editable
    ? "New worktrees start from the base branch. " + fetchNote
    : "Read-only. Open an interactive connection to fetch branches or change the base branch."
}

function projectRoot(scope) {
  const editable = typeof scope.write === "function"
  const group = currentGroup(scope, currentBranch(scope.targets))

  async function back() {
    await scope.check()
    return projectRoot(scope)
  }

  if (editable) group.rows[0].actions = [loadAction({ ...scope, back }, "Fetch Branches")]
  return { title: "Base Branch", note: projectNote(editable), groups: [group] }
}

function projectPage(rows, editable) {
  const group = { title: "Local Git Projects", rows }
  if (!rows.length) group.note = "No local Git projects available."
  const note = projectNote(editable)
  return { title: "Base Branch", note, groups: [group] }
}

function projectRow(scope) {
  const { name, targets, write, detail } = scope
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
      currentGroup(scope, current, listing),
      { title: "Remote branches", rows, note: resultsNote(listing, matches.length, offset) }
    ],
    fields: [
      { title: "Search branches", key: "query", value: query, placeholder: "Remote or branch" }
    ],
    actions,
    back: offset ? () => show(offset - pageSize) : scope.back
  }
}

function currentGroup({ name, targets, write }, current, listing) {
  const details = []
  const missing = listing && current && !listing.branches.has(current)
  if (missing) details.push("Unavailable.")
  if (targets.every(({ project }) => project.worktreeBase == null))
    details.push("No base branch is set. Codevisor tries origin/main for new worktrees.")
  if (listing?.incomplete) details.push("Some branches couldn’t be loaded. Try reloading.")

  const row = { title: current || "Unavailable", value: "Current", detail: details.join(" ") }
  const group = { title: name, rows: [row] }
  if (!mixedBases(targets)) return group

  group.note = "Saved base branches differ across local Git checkouts."
  if (typeof write === "function")
    group.note += " Choose a remote branch to align all local Git checkouts."
  return group
}

function mixedBases(targets) {
  const first = targets[0].project.worktreeBase ?? null
  return targets.some(({ project }) => !isDeepStrictEqual(project.worktreeBase ?? null, first))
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
  const apply = () => patchTargets(scope, worktreeBase)
  if (scope.updateBase) await scope.updateBase(scope.id, worktreeBase, apply)
  else await apply()
  return branchPage(scope, listing, query, 0, "Saved. New worktrees will use " + name + ".")
}

async function patchTargets(scope, worktreeBase) {
  let listing
  for (const target of scope.targets) {
    const { project } = target
    if (isDeepStrictEqual(project.worktreeBase, worktreeBase)) continue
    const expected = { ...project, worktreeBase }
    const receipt = await scope.write("PATCH", "projects/" + project.id, { worktreeBase }, 200)
    if (!isDeepStrictEqual(projectRecord(receipt), expected)) throw new Error(changed)
    target.project = expected
    listing = await scope.check()
  }
  return listing ?? scope.check()
}
