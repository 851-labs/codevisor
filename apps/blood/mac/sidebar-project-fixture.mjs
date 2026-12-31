import { entry, hidden, projects, sidebarServer } from "./sidebar-sync-fixture.mjs"

export const [tour, notes, library] = projects
export const chat = "00000000-0000-4000-b000-000000000004"
export const companion = "00000000-0000-4000-b000-000000000005"
export const shelf = "repo|git.example/aurora/library"
export const design = "repo|git.example/aurora/design"
export const firstLoose = "no-project:" + notes.toUpperCase()
export const lastLoose = "no-project:" + chat.toUpperCase()
export const projectKey = "sidebar.projectOrder"

export async function projectSidebar(t) {
  const state = await sidebarServer(t)
  const { navigation, preferences, sections } = state
  sections.entries = []
  preferences.entries[0].value = []
  preferences.entries.push(entry(projectKey, [design, hidden, firstLoose, shelf]))
  const [original] = navigation.projects
  const [first, second, third] = navigation.workspaces
  const [location] = original.locations
  function folder(id, name, properties) {
    const folderPath = location.folderPath + "-" + id
    const place = { ...location, projectId: id, id: "location-" + id, folderPath }
    navigation.projects.push({ ...original, id, name, ...properties, locations: [place] })
    return { projectId: id, rootDirectory: folderPath }
  }
  Object.assign(second, folder("inline", "No project", { isScratch: true }))
  Object.assign(third, folder("shelf", "Pattern Library", { repoKey: shelf.slice(5) }))
  navigation.workspaces.push({
    ...second,
    id: chat,
    name: "Friday notes",
    handle: "friday-notes",
    sidebarPosition: "9000000000008"
  })
  navigation.workspaces.push({
    ...third,
    id: companion,
    name: "Modal transitions",
    handle: "modal-transitions",
    sidebarPosition: "a000000000008"
  })
  first.name = "Review spacing"
  original.name = "Aurora"
  original.repoKey = design.slice(5)
  return state
}
