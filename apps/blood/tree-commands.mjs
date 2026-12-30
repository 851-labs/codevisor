const imports = new Set(["@import-entries", "@import-progress", "@cancel-import"])
const operations = new Set(["@create-entry", "@rename-entry", "@trash-entries", "@copy-files"])

export function importCommand(route) {
  return imports.has(route)
}

export function treeCommand(id) {
  const index = id.indexOf(":")
  if (index < 0) return false
  const route = id.slice(0, index)
  return operations.has(route) || importCommand(route)
}
