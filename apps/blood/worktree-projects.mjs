import { isDeepStrictEqual } from "node:util"

import { clonePanel } from "./clone-panel.mjs"
import { cloneResult } from "./clone-project-check.mjs"
import { launchProjects } from "./launch-project.mjs"
import { modelScope } from "./model-scope.mjs"
import { localProjects } from "./project-choices.mjs"
import { projectDefaults } from "./project-defaults.mjs"
import { projectPanel } from "./project-panel.mjs"
import { projectStars } from "./project-stars.mjs"
import { projectBinding } from "./settings-project-target.mjs"
import { settingsProjects } from "./settings-projects.mjs"

export function worktreeProjects({
  repo,
  profiles = repo,
  defaults,
  info,
  navigation,
  view,
  sides,
  preferences,
  get,
  post,
  cloning,
  frame
}) {
  function prepare(listing, projects) {
    const folders = launchProjects(projects, info.id, listing)
    for (const project of projects) {
      if (project.unavailable) folders.delete(project.id)
    }
    const page = { projects }
    const stars = projectStars({
      repo: profiles,
      info,
      navigation: listing,
      view: page,
      preferences,
      get: frame ? undefined : get
    })
    const settings = modelScope({ sides, info, navigation: listing, projects, get, defaults })
    const remembered =
      defaults && projectDefaults({ storage: profiles, info, navigation: listing, projects, get })
    const verify = frame ? undefined : settingsProjects(info, listing, projects)
    return {
      defaults: remembered,
      folders,
      installed: new Map(folders),
      page,
      stars,
      settings,
      verify,
      cursor: listing.eventCursor
    }
  }

  let current = prepare(navigation, view.projects)
  Object.assign(view, current.page)
  view.project_access = true
  if (post) view.can_add_project = true

  let latest = current.cursor
  async function readProject(path) {
    const result = await get(path)
    if (path === "navigation") {
      if (
        !Number.isSafeInteger(latest) ||
        !Number.isSafeInteger(result?.eventCursor) ||
        result.eventCursor < latest
      )
        throw new Error("Stale projects")
      latest = result.eventCursor
    }
    return result
  }

  async function inspectProjects() {
    const installed = current
    try {
      const listing = await readProject("navigation")
      if (installed === current && listing.eventCursor === latest) return installed.verify(listing)
    } catch {}
    throw new Error("Could not verify project settings")
  }

  function bindSettings(project) {
    const installed = current
    function check() {
      if (installed !== current || frame) throw new Error("Projects changed")
    }
    return projectBinding(
      project,
      installed,
      async () => {
        check()
        const result = await readProject("navigation")
        check()
        return result
      },
      (next) => {
        check()
        publish(next)
      }
    )
  }

  function install({ navigation: listing, project }) {
    if (!Number.isSafeInteger(listing.eventCursor) || listing.eventCursor < current.cursor)
      throw new Error("Stale projects")
    const next = prepare(listing, localProjects(info, listing))
    if (!next.folders?.has(project)) throw new Error("Unavailable project")
    const page = { ...next.page, selected: project }
    if (Buffer.byteLength(JSON.stringify(page)) > 900000) throw new Error("Project list too large")
    publish(next)
    return page
  }

  function publish(next) {
    current = next
    delete view.can_star_projects
    delete view.project_star_error
    Object.assign(view, next.page)
  }

  let changingBase = false

  async function updateBase(id, base, apply) {
    const installed = current
    const bound = installed.folders?.get(id)
    const row = installed.page.projects.find((p) => p.id === id)
    if (changingBase || frame || !row?.git || row.unavailable || !bound?.repository)
      throw new Error("Unavailable project")
    changingBase = true
    try {
      const listing = await apply()
      if (
        installed !== current ||
        listing.eventCursor < latest ||
        !installed.verify(listing).some((p) => p.id === id)
      )
        throw new Error("Projects changed")
      const next = launchProjects([{ ...row }], info.id, listing).get(id)
      const expected = { ...bound, repository: { ...bound.repository, ...base } }
      if (!isDeepStrictEqual(next, expected)) throw new Error("Project changed")
      installed.folders.set(id, next)
      installed.installed.set(id, next)
      latest = listing.eventCursor
    } finally {
      changingBase = false
    }
  }

  function discover(listing) {
    if (changingBase) throw new Error("Updating project")
    const cursor = listing.eventCursor
    if (frame || !Number.isSafeInteger(cursor) || cursor < latest || cursor < current.cursor)
      return undefined
    const previous = current.page.projects
    const ids = new Set(previous.map((project) => project.id.toLowerCase()))
    const available = localProjects(info, listing)
    const choices = new Map(available.map((row) => [row.id, row]))
    const folders = launchProjects(available, info.id, listing)
    const projects = previous.map((row) => {
      const bound = current.installed.get(row.id)
      const next = folders.get(row.id)
      if (!bound || !next || !isDeepStrictEqual({ ...bound, name: next.name }, next))
        return { ...row, unavailable: true }
      return choices.get(row.id)
    })
    for (const project of available) {
      if (projects.length >= 128) break
      if (!ids.has(project.id.toLowerCase())) projects.push(project)
    }
    const changed = projects.filter((row, i) => !isDeepStrictEqual(previous[i], row))
    if (!changed.length) return undefined
    const next = prepare(listing, projects)
    for (const [id, binding] of current.installed) next.installed.set(id, binding)
    return {
      projects,
      page: { ...next.page, selected: "", projects: changed },
      install() {
        next.settings = current.settings
        next.settings.extend(listing, projects)
        latest = cursor
        publish(next)
      }
    }
  }

  const clones =
    post && cloning && !frame
      ? clonePanel({
          transport: cloning,
          get: readProject,
          confirm: (evidence) => install(cloneResult({ ...evidence, repo, info }))
        })
      : undefined

  return {
    discover,
    bindSettings,
    updateBase,
    get defaults() {
      return current.defaults
    },
    get settings() {
      return current.settings
    },
    folders: { get: (id) => current.folders?.get(id) },
    inspectProjects: frame ? undefined : inspectProjects,
    star: frame ? undefined : (raw) => current.stars.change(raw),
    addProject: frame ? undefined : projectPanel({ info, get: readProject, post, install, clones })
  }
}
