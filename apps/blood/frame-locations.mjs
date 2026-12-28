import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { localFolder, verifyProject } from "./launch-project.mjs"
import { localProjects } from "./project-choices.mjs"

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const options = new Set([
  "worktree",
  "dark",
  "size",
  "scale",
  "hover",
  "hide-sidebar",
  "timings",
  "output",
  "no-build",
  "project",
  "locations",
  "projects",
  "draft-stdin",
  "parameters",
  "models",
  "harness",
  "model",
  "effort"
])

export function projectFlags(values) {
  if (values.project === undefined && values.locations === undefined) return undefined
  const ids = values.project
  if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || !uuid.test(ids[0]))
    throw new Error("Choose one local project UUID with --project.")
  if (values.worktree !== true && !isDeepStrictEqual(values.worktree, [true]))
    throw new Error("Use --project with --worktree.")
  const conflict = Object.keys(values).find((key) => values[key] != null && !options.has(key))
  if (conflict) throw new Error(`--project cannot be used with --${conflict}.`)
  if (
    values.locations !== undefined &&
    (!isDeepStrictEqual(values.locations, [true]) || values.models || values.projects)
  )
    throw new Error("Use --locations once without another picker.")
  return ids[0].toLowerCase()
}

function selectedProject(projects, id, locations) {
  const rows = projects.filter((p) => p?.id?.toLowerCase() === id)
  if (rows.length !== 1 || rows[0].unavailable)
    throw new Error("Choose one available local project.")
  if (locations && rows[0].git !== true)
    throw new Error("Choose a local Git repository for --locations.")
  return rows[0]
}

export function selectFrameProject(values, frame) {
  const id = projectFlags(values)
  if (!id) return
  frame.project = selectedProject(frame.navigation.projects, id, values.locations).id
  if (values.locations) frame.locations = true
}

export function frameFolder(frame, info, navigation, view, get) {
  const id = frame && projectFlags(frame)
  if (!id) return undefined
  const project = selectedProject(view.projects, id, frame.locations)
  const folder = localFolder(navigation.projects, info.id, project.id, false)
  let identity
  try {
    identity = checkoutIdentity(folder.path)
  } catch {
    throw new Error("The selected project directory is unavailable.")
  }
  const plan = { ...folder, server: info.id, identity }
  return {
    path: folder.path,
    verify: async () => {
      const latest = await get("navigation")
      const current = selectedProject(localProjects(info, latest), id, frame.locations)
      if (!isDeepStrictEqual(current, project)) throw new Error("The local project changed.")
      verifyProject(plan, latest.projects)
    }
  }
}
