import { isDeepStrictEqual } from "node:util"

import { machineProjectGroups } from "./project-choices.mjs"
import { validId } from "./records.mjs"
import { refPart, safeProjectPath, settingsProjects } from "./settings-projects.mjs"

const legacyBase = { remote: "origin", branch: "main" }
const pageSize = 20
const labelLimit = 512
const fetchNote = "Git may contact remotes and prune stale remote-tracking branches."
const changed = "The project changed. Refresh Projects and try again."

export async function branchPanel(api) {
  const { get, info, write, project } = api
  if (project !== undefined && !validId(project)) throw new Error(changed)
  const read = navigationReader(get, info)
  async function projects() {
    const entries = await branchSources(api, read)
    if (project !== undefined) {
      const selected = entries.find((e) => e.row.id === project)
      if (!selected?.scope) throw new Error(changed)
      return projectRoot(selected.scope)
    }
    const rows = entries
      .filter((e) => e.scope)
      .map((e) => projectRow({ ...e.scope, back: projects }))
    return projectPage(rows, typeof write === "function")
  }
  return projects()
}

export async function branchSources(
  { get, info, write, connectedComputer, updateBase },
  read = navigationReader(get, info, connectedComputer)
) {
  const listing = await read()
  const groups = machineProjectGroups(info.id, listing)
  const choices = groups.map(({ choice }) => choice)
  const verify = settingsProjects(info, listing, choices, connectedComputer)
  const context = { read, verify, info, get, write, updateBase }
  const byId = new Map(groups.map((group) => [group.choice.id, group]))
  return verify(listing).map((row) => {
    const group = byId.get(row.id)
    const scope = group.choice.git ? projectScope(context, group, row) : undefined
    return { row, group, scope }
  })
}

function navigationReader(get, info, connected) {
  const { id, machineId, kind } = info ?? {}
  let cursor = 0

  function local() {
    return (
      (kind === "local" || (kind === "remote" && connected)) &&
      info.kind === kind &&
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
    const fresh = machineProjectGroups(info.id, listing).find(({ choice }) => choice.id === id)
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

export function locationBranches(entries, back) {
  const sources = entries.map((item) => item.scope)
  if (!sources.length || sources.some((source) => !source?.write)) return undefined
  const targets = sources.flatMap((scope) => scope.targets)
  const names = entries.map((item) => item.computer.label).join(", ")
  const where = "on " + names
  const label = sources[0].label + " " + where
  if (label.length > 1440) return undefined
  const scope = {
    sources,
    targets,
    where,
    label,
    name: sources[0].name,
    write: sources[0].write,
    back,
    async check() {
      for (const source of sources) await source.check()
    }
  }
  return loadAction(scope, sources.length === 1 ? "Branches…" : "All Computers…")
}

async function sharedBranches(scope) {
  let branches
  let incomplete = false
  await scope.check()
  for (const source of scope.sources) {
    for (const target of source.targets) {
      const items = await remoteBranches(source.get, target.project.id)
      await source.check()
      const valid = new Map()
      if (!mergeBranches(valid, items)) incomplete = true
      if (!branches) branches = valid
      else
        for (const [name, item] of branches) {
          if (!valid.has(name)) branches.delete(name)
          else if (!valid.get(name).isDefault) item.isDefault = false
        }
    }
  }
  await scope.check()
  return { branches: branches ?? new Map(), incomplete }
}

async function fetchBranches(scope) {
  if (scope.sources) return sharedBranches(scope)
  const { get, check, targets } = scope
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

function currentGroup({ name, targets, write, where }, current, listing) {
  const details = []
  if (where) details.push("Selected checkouts " + where + ".")
  const missing = listing && current && !listing.branches.has(current)
  if (missing) details.push("Unavailable.")
  if (targets.every(({ project }) => project.worktreeBase == null))
    details.push("No base branch is set. Codevisor tries origin/main for new worktrees.")
  if (listing?.incomplete) details.push("Some branches couldn’t be loaded. Try reloading.")

  const row = { title: current || "Unavailable", value: "Current", detail: details.join(" ") }
  const group = { title: name, rows: [row] }
  if (!mixedBases(targets)) return group

  if (where) {
    group.note = "Choose a shared branch to align the listed Git checkouts."
    return group
  }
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
  const where =
    scope.where ?? (count === 1 ? "on this machine" : `in all ${count} local Git checkouts`)
  row.actions = [
    {
      title: "Set Base",
      confirm:
        `Use ${name} for new worktrees in ${scope.label}${scope.where ? "" : " " + where}? Codevisor will recheck the branch. ${fetchNote}` +
        (scope.sources?.length > 1
          ? " Computers update separately. If one fails, earlier changes may remain."
          : ""),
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

  if (scope.sources) {
    for (const source of scope.sources) {
      await scope.check()
      await applyBase(source, selected.base)
    }
    await scope.check()
  } else await applyBase(scope, selected.base)
  return branchPage(scope, listing, query, 0, "Saved. New worktrees will use " + name + ".")
}

async function applyBase(scope, worktreeBase) {
  const apply = () => patchTargets(scope, worktreeBase)
  if (scope.updateBase) await scope.updateBase(scope.id, worktreeBase, apply)
  else await apply()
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
