import { branchSources, locationBranches } from "./settings-base-branch.mjs"
import { clonePanel } from "./settings-clone.mjs"
import { settingsComputers, computerPage } from "./settings-computers.mjs"
import { listPage } from "./settings-plugin-details.mjs"
import { baseBranch, safeProjectPath, safeProjectText } from "./settings-projects.mjs"
import { projectLocation, storagePanel } from "./settings-storage.mjs"

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" })
const unavailable = "This computer is no longer available. Refresh Project Locations."
const batch = 20

function shortened(value, limit) {
  if (value.length <= limit) return value
  const half = Math.floor((limit - 1) / 2)
  return value.slice(0, half).toWellFormed() + "…" + value.slice(-half).toWellFormed()
}

async function report(computer, projects, project) {
  try {
    const api = await computer.access()
    const updateBase = computer.local ? projects?.updateBase : computer.api.updateBase
    const target = computer.local && project ? projects.bindSettings(project) : undefined
    const get = (path) => (target && path === "navigation" ? target.listing() : api.get(path))
    const [entries, place] = await Promise.all([
      branchSources({ ...api, get, updateBase }).catch(() => undefined),
      projectLocation(api.get).catch(() => undefined)
    ])
    computer.current()
    return { computer, entries, place }
  } catch {
    return { computer }
  }
}

function storageRow({ computer, place }, back) {
  const row = { title: computer.label }
  if (!place?.storage && !place?.clone_folder) return { ...row, detail: "Storage unavailable" }
  const disk = place.storage
  row.value = disk ? disk.name : "Clone location"
  row.detail = shortened(
    disk ? [disk.folder, disk.failure || disk.detail].join(" · ") : place.clone_folder,
    2000
  )
  const title = disk ? "Storage…" : "Clone Location…"
  row.actions = [
    {
      title,
      run: async () => {
        const client = await computer.access()
        const page = await (disk ? storagePanel : clonePanel)(client)
        computer.current()
        return computerPage(computer, page, back)
      }
    }
  ]
  return row
}

function collect(reports) {
  const byRepository = new Map()
  for (const { computer, entries } of reports) {
    for (const entry of entries ?? []) {
      const { row, group } = entry
      const name = group.choice.name
      if (!safeProjectText(name, 256)) continue
      const key = row.repository ? "repo:" + row.repository : JSON.stringify([computer.id, row.id])
      if (!byRepository.has(key))
        byRepository.set(key, { name, key, repository: row.repository, entries: [] })
      byRepository.get(key).entries.push({ ...entry, computer })
    }
  }
  return Array.from(byRepository.values()).toSorted(
    (a, b) => collator.compare(a.name, b.name) || collator.compare(a.key, b.key)
  )
}

function matches(project, query) {
  if (!query) return true
  const test = (value) => value.toLowerCase().includes(query)
  if (test(project.name) || test(project.repository)) return true
  return project.entries.some(
    ({ computer, row, group }) =>
      test(computer.label) || test(group.choice.name) || row.locations.some(test)
  )
}

function locationPage(project, back, reopen, offset = 0) {
  const { name, repository, entries } = project
  const groups = []
  for (const entry of entries) {
    const { group, computer, scope } = entry
    const rows = group.members.map((member) => {
      const folder = member.folder.path
      const title = safeProjectPath(folder) ? shortened(folder, 512) : "Location unavailable"
      if (!member.git) return { title, value: "Folder" }
      const saved = member.project.worktreeBase
      const base = saved == null ? "Default" : baseBranch(saved) || "Unavailable"
      return { title, detail: "Base branch · " + base }
    })
    const action = scope && locationBranches([entry], reopen)
    if (action) rows[0].actions = [action]
    groups.push({ title: computer.label, rows })
  }
  const git = entries.filter((item) => item.scope)
  const page = listPage(
    name,
    groups,
    offset,
    (next) => locationPage(project, back, reopen, next),
    back
  )
  const note = [repository]
  if (git.length > 1) {
    const align = locationBranches(git, reopen)
    if (align) {
      page.actions ??= []
      page.actions.push(align)
      note.push("Choose All Computers to set one shared base branch for these Git checkouts.")
    }
  }
  page.note = note.filter(Boolean).join("\n")
  return page
}

export function projectLocations(local, connect, confirmed, projects) {
  async function load(project) {
    if (!local.write || !connect) throw new Error(unavailable)
    const list = settingsComputers(local, connect, "projects", confirmed)
    if (list.length < 2) throw new Error(unavailable)
    const reports = await Promise.all(list.map((computer) => report(computer, projects, project)))
    return { reports, groups: collect(reports) }
  }

  function overview({ reports, groups }, query = "", offset = 0) {
    const results = groups.filter((project) => matches(project, query.trim().toLowerCase()))
    const last = Math.max(0, Math.ceil(results.length / batch) - 1) * batch
    const at = Math.min(offset, last)
    const show = (text, position) => overview({ reports, groups }, text, position)
    const refresh = async () => overview(await load(), query, at)
    const rows = results.slice(at, at + batch).map((project) => {
      const { name, repository, entries, key } = project
      const count = entries.reduce((n, entry) => n + entry.group.members.length, 0)
      const open = async () => {
        const fresh = await load()
        const next = fresh.groups.find((item) => item.key === key)
        if (!next) throw new Error(unavailable)
        return locationPage(next, refresh, open)
      }
      const labels = entries.map((item) => item.computer.label).join(", ")
      return {
        title: name,
        value: count === 1 ? "1 location" : count + " locations",
        detail: shortened([repository, labels].filter(Boolean).join(" · "), 2000),
        actions: [{ title: "Locations", run: open }]
      }
    })
    const actions = [{ title: "Search", run: ({ query: input }) => show(input.trim(), 0) }]
    if (query) actions.push({ title: "Clear", run: () => show("", 0) })
    if (at + batch < results.length)
      actions.push({ title: "More", run: () => show(query, at + batch) })
    actions.push({ title: "Refresh", run: refresh })
    const missing = reports.filter((item) => !item.entries).map((item) => item.computer.label)
    const page = {
      title: "Project Locations",
      fields: [
        {
          title: "Find projects",
          key: "query",
          value: query,
          placeholder: "Project, repository, folder or computer"
        }
      ],
      groups: [
        {
          title: "Projects",
          rows: rows.length
            ? rows
            : [{ title: query ? "No matching projects" : "No projects available" }],
          note: results.length > batch ? `${at + 1}–${at + rows.length} of ${results.length}` : ""
        },
        { title: "Storage", rows: reports.map((item) => storageRow(item, refresh)) }
      ],
      actions
    }
    if (missing.length)
      page.note = shortened(
        "Projects unavailable on " + missing.join(", ") + ". Refresh to try again.",
        2000
      )
    if (at) page.back = () => show(query, at - batch)
    return page
  }

  return async (_, project) => {
    if (project === undefined) return overview(await load())
    async function reopen() {
      const { groups } = await load(project)
      const selected = groups.find((group) =>
        group.entries.some((e) => e.computer.local && e.row.id === project)
      )
      if (!selected) throw new Error(unavailable)
      return locationPage(selected, undefined, reopen)
    }
    return reopen()
  }
}
