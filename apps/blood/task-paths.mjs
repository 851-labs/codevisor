const scope = /^(?:sessions\/[a-z0-9_-]{1,128}\/tasks|workspaces\/[a-z0-9_-]{1,128}\/exec-tasks)\//i

export function taskOperation(path, operation) {
  if (!scope.test(path)) return false
  const parts = path.split("/")
  if (parts.length !== 5 || parts[4] !== operation) return false
  const id = parts[3]
  try {
    const task = decodeURIComponent(id)
    return /^[a-z0-9_-][a-z0-9_.:-]{0,127}$/i.test(task) && encodeURIComponent(task) === id
  } catch {
    return false
  }
}

export function taskStop(path) {
  if (!scope.test(path)) return false
  if (!taskOperation(path, "stop")) throw new Error("Invalid task path")
  return true
}
