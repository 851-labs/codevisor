const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export function frameTarget(tab, split) {
  const primary = parseTab(tab)
  if (split === undefined) return primary

  const { file } = parseTab(split)
  if (file === undefined) throw new Error("Use --split-with file:<pane UUID>.")
  return { ...primary, splitWith: file }
}

export function validateFrameIds(target, thread, project, worked) {
  const tab = target.archive ?? target.file ?? target.tab
  const ids = { tab, "split-with": target.splitWith, thread, project, worked }
  for (const [option, id] of Object.entries(ids)) {
    if (id !== undefined && !uuid.test(id)) throw new Error(`Expected a UUID for --${option}.`)
  }

  if (target.splitWith && tab.toLowerCase() === target.splitWith.toLowerCase())
    throw new Error("Choose distinct IDs for --tab and --split-with.")
}

function parseTab(tab) {
  if (tab?.startsWith("archive:")) return { archive: tab.slice("archive:".length) }
  if (tab?.startsWith("file:")) return { file: tab.slice("file:".length) }
  return { tab }
}
