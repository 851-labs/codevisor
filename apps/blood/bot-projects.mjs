import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { validName } from "./bot-create.mjs"
import { localProjectGroups } from "./project-choices.mjs"
import { validId } from "./records.mjs"
import { refPart, safeProjectPath, settingsProjects } from "./settings-projects.mjs"

function requireCurrent(condition) {
  if (!condition) throw new Error("Bot projects unavailable")
}

export function checkouts(root, bot) {
  requireCurrent(safeProjectPath(root) && bot.rootPath === root && Array.isArray(bot.projects))
  const names = new Set()
  const linked = new Map()
  for (const row of bot.projects) {
    requireCurrent(validId(row?.projectId) && typeof row.folderName === "string")
    const key = row.projectId.toLowerCase()
    const folder = row.folderName.toLowerCase()
    requireCurrent(
      key !== bot.projectId.toLowerCase() &&
        !linked.has(key) &&
        !names.has(folder) &&
        refPart(row.folderName) &&
        typeof row.branch === "string" &&
        row.branch.split("/").every(refPart) &&
        row.path === root + "/" + row.folderName
    )
    names.add(folder)
    linked.set(key, row)
  }
  return linked
}

function eligible(info, listing, linked) {
  const groups = localProjectGroups(info, listing)
  const verify = settingsProjects(
    info,
    listing,
    groups.map(({ choice }) => choice)
  )
  const allowed = new Set(verify(listing).map((row) => row.id))
  const choices = new Map()
  for (const { choice, members } of groups) {
    if (!allowed.has(choice.id)) continue
    for (const member of members) {
      const { git, folder, project, repoKey, id, name } = member
      if (!git || !validName(name) || !safeProjectPath(folder.path)) continue
      const checkout = linked.get(id.toLowerCase())
      if (checkout && checkout.projectId !== id) continue
      const { origin, worktreeBase } = project
      choices.set(id, { id, name, folder, origin, repoKey, worktreeBase, checkout })
    }
  }
  return choices
}

function verifyChange(before, after, target) {
  const remaining = new Map(after)
  const changed = remaining.delete(target.id.toLowerCase())
  requireCurrent(changed === !target.checkout)
  if (changed) requireCurrent(after.get(target.id.toLowerCase()).projectId === target.id)
  const others = new Map(before)
  others.delete(target.id.toLowerCase())
  requireCurrent(isDeepStrictEqual(remaining, others))
}

function source(target) {
  const { checkout: _checkout, ...project } = target
  return project
}

function sort(a, b) {
  const order = Number(!!b.checkout) - Number(!!a.checkout)
  return order || a.name.localeCompare(b.name) || a.folder.path.localeCompare(b.folder.path)
}

export function botProjects({ info, bot, readCurrent, unchanged, write }) {
  const { id, rootPath } = bot
  const path = "bots/" + encodeURIComponent(id) + "/projects"
  let cursor = 0
  let offered

  async function snapshot() {
    const { bot: current, navigation } = await readCurrent()
    requireCurrent(Number.isSafeInteger(navigation.eventCursor) && navigation.eventCursor >= cursor)
    const linked = checkouts(rootPath, current)
    const choices = eligible(info, navigation, linked)
    cursor = navigation.eventCursor
    return { linked, choices }
  }

  function present({ linked, choices }) {
    const targets = new Map()
    const rows = []
    let included = 0
    for (const target of [...choices.values()].toSorted(sort)) {
      if (rows.length === 128) break
      const token = randomUUID()
      const { name, folder, checkout } = target
      targets.set(token, target)
      if (checkout) included++
      rows.push({ name, token, folder: folder.path, attached: !!checkout })
    }
    offered = { targets, linked }
    return { rows, incomplete: included !== linked.size || rows.length < choices.size }
  }

  async function list() {
    offered = undefined
    return present(await snapshot())
  }

  async function change(token, removing) {
    const target = offered?.targets.get(token)
    requireCurrent(target && !!target.checkout === removing)
    const { linked } = offered
    offered = undefined
    const current = await snapshot()
    requireCurrent(isDeepStrictEqual(linked, current.linked))
    requireCurrent(isDeepStrictEqual(target, current.choices.get(target.id)))
    let result
    if (removing) result = await write("DELETE", path + "/" + encodeURIComponent(target.id))
    else result = await write("POST", path, { projectId: target.id })
    unchanged(result)
    const receipt = checkouts(rootPath, result)
    verifyChange(linked, receipt, target)
    const fresh = await snapshot()
    requireCurrent(isDeepStrictEqual(fresh.linked, receipt))
    requireCurrent(isDeepStrictEqual(source(target), source(fresh.choices.get(target.id))))
    return present(fresh)
  }

  async function forkSource() {
    requireCurrent(validName(bot.symbolName))
    const initial = await snapshot()
    const projects = forkProjects(initial)

    async function verify() {
      const latest = await snapshot()
      requireCurrent(isDeepStrictEqual(projects, forkProjects(latest)))
    }

    function confirm(copy) {
      requireCurrent(copy.rootPath !== rootPath)
      const copies = checkouts(copy.rootPath, copy)
      requireCurrent(copies.size === projects.size)
      for (const project of projects.values()) {
        const checkout = copies.get(project.id.toLowerCase())
        requireCurrent(
          checkout?.projectId === project.id && checkout.branch !== project.checkout.branch
        )
      }
    }

    return { id, name: bot.name, symbolName: bot.symbolName, count: projects.size, verify, confirm }
  }

  return { list, change, forkSource }
}

function forkProjects({ linked, choices }) {
  const projects = new Map()
  for (const row of linked.values()) {
    const target = choices.get(row.projectId)
    requireCurrent(target?.checkout === row)
    projects.set(row.projectId, target)
  }
  return projects
}
