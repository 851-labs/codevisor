import { validId } from "./records.mjs"
import { branchPanel } from "./settings-base-branch.mjs"
import { deleteProjectPanel } from "./settings-delete-project.mjs"

function demand(ok) {
  if (!ok) throw new Error("Refresh Projects to review this project's current locations")
}

export function projectPanels({ projects, registry, sidebar }) {
  function scoped(context, project) {
    demand(validId(project) && projects)
    const target = projects.bindSettings(project)
    const get = (path) => (path === "navigation" ? target.listing() : context.get(path))
    return { ...context, project, get, target }
  }

  async function deletion(context, project) {
    demand(context.write && registry && sidebar)
    const api = scoped(context, project)
    const panel = await deleteProjectPanel(api)
    const impact = { project, workspaces: panel.workspaces }
    const actions = panel.actions.map((action) => ({
      ...action,
      async change() {
        const result = await action.change()
        api.target.remove(result.deletedProjects, impact.workspaces)
        for (const id of impact.workspaces) {
          registry.remove(id)
          sidebar.remove(id)
        }
        return { title: result.title, note: result.note, removal: impact }
      }
    }))
    return { ...panel, actions, impact }
  }

  return {
    branches: (context, project) =>
      branchPanel({
        ...(project === undefined ? context : scoped(context, project)),
        updateBase: projects?.updateBase
      }),
    deleteProject: deletion
  }
}

export function projectBinding(project, installed, get, publish) {
  demand(
    validId(project) && installed.page.projects.some((p) => p.id === project && !p.unavailable)
  )
  let opened = false
  let latest
  async function listing() {
    const snapshot = await get()
    if (!opened) {
      demand(installed.verify(snapshot).some((p) => p.id === project))
      opened = true
    }
    latest = snapshot
    return snapshot
  }

  function remove(ids, workspaces) {
    demand(opened && latest && ids.includes(project) && ids.every(validId))
    const keep = (p) => !ids.includes(p.id)
    demand(latest.projects.every(keep))
    const removed = new Set(workspaces)
    demand(!latest.workspaces.some((row) => ids.includes(row.projectId) || removed.has(row.id)))
    const page = {
      ...installed.page,
      projects: installed.page.projects.filter(keep),
      project_stars: installed.page.project_stars.filter((id) => !ids.includes(id))
    }
    const folders = new Map(installed.folders)
    const bindings = new Map(installed.installed)
    for (const id of ids) {
      folders.delete(id)
      bindings.delete(id)
    }
    publish({ ...installed, page, folders, installed: bindings, cursor: latest.eventCursor })
  }

  return { listing, remove }
}
