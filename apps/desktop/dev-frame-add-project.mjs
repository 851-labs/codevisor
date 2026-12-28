const allowed = new Set([
  "worktree",
  "new-project",
  "no-build",
  "size",
  "dark",
  "variant",
  "scale",
  "timings",
  "output",
  "hide-sidebar"
])

export const newProjectOption = { type: "boolean", multiple: true }

export function validateNewProject(values) {
  if (values["new-project"] === undefined) return
  if (!single(values.worktree) || !single(values["new-project"]))
    throw new Error("Use --worktree --new-project once.")
  for (const flag of Object.keys(values)) {
    if (values[flag] != null && !allowed.has(flag))
      throw new Error(`--new-project cannot be used with --${flag}.`)
  }
}

function single(value) {
  return value === true || (Array.isArray(value) && value.length === 1 && value[0] === true)
}
