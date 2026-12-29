import { clonePanel } from "./clone-panel.mjs"
import { cloneResult } from "./clone-project-check.mjs"
import { launchProjects } from "./launch-project.mjs"
import { modelScope } from "./model-scope.mjs"
import { localProjects } from "./project-choices.mjs"
import { projectPanel } from "./project-panel.mjs"
import { projectStars } from "./project-stars.mjs"
import { settingsProjects } from "./settings-projects.mjs"

export function worktreeProjects({
  repo,
  profiles = repo,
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
    const folders = post ? launchProjects(projects, info.id, listing) : undefined
    const page = { projects }
    const stars = projectStars({
      repo: profiles,
      info,
      navigation: listing,
      view: page,
      preferences,
      get: frame ? undefined : get
    })
    const settings = modelScope({ sides, info, navigation: listing, projects, get })
    const verify = frame ? undefined : settingsProjects(info, listing, projects)
    return { folders, page, stars, settings, verify, cursor: listing.eventCursor }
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

  function install({ navigation: listing, project }) {
    if (!Number.isSafeInteger(listing.eventCursor) || listing.eventCursor < current.cursor)
      throw new Error("Stale projects")
    const next = prepare(listing, localProjects(info, listing))
    if (!next.folders?.has(project)) throw new Error("Unavailable project")
    const page = { ...next.page, selected: project }
    if (Buffer.byteLength(JSON.stringify(page)) > 900000) throw new Error("Project list too large")
    current = next
    delete view.can_star_projects
    delete view.project_star_error
    Object.assign(view, next.page)
    return page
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
    get settings() {
      return current.settings
    },
    folders: { get: (id) => current.folders?.get(id) },
    inspectProjects: frame ? undefined : inspectProjects,
    star: frame ? undefined : (raw) => current.stars.change(raw),
    addProject: frame ? undefined : projectPanel({ info, get: readProject, post, install, clones })
  }
}
