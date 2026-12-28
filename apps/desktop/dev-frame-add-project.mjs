const allowed = new Set([
  "worktree",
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
  const option = values["clone-repository"] === undefined ? "new-project" : "clone-repository"
  if (values[option] === undefined) return
  if (!single(values.worktree) || !single(values[option]))
    throw new Error(`Use --worktree --${option} once.`)
  for (const flag of Object.keys(values)) {
    if (values[flag] != null && flag !== option && !allowed.has(flag))
      throw new Error(`--${option} cannot be used with --${flag}.`)
  }
}

function single(value) {
  return value === true || (Array.isArray(value) && value.length === 1 && value[0] === true)
}
