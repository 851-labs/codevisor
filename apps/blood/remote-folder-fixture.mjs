import { posix } from "node:path"

export function folderOffice(data) {
  const home = "/srv/a studio"
  const garden = home + "/Garden + 芽"
  const folders = new Set([
    "/",
    "/srv",
    home,
    home + "/project",
    garden,
    home + "/.cache",
    home + "/Drafts"
  ])
  const git = new Set([home + "/project"])
  const links = new Set()
  const reads = []
  const writes = []
  const fixture = { home, garden, folders, links, git, reads, writes }
  function list(path, all) {
    const entries = []
    for (const folder of folders) {
      if (folder === path || posix.dirname(folder) !== path) continue
      const name = posix.basename(folder)
      if (!all && name.startsWith(".")) continue
      entries.push({ name, path: folder, isGitRepo: git.has(folder) })
    }
    return { path, parent: path === "/" ? null : posix.dirname(path), entries }
  }
  function register(path) {
    const id = "garden-" + data.nav.projects.length
    const { createdAt, locations } = data.nav.projects[0]
    const location = {
      id: id + "-location",
      createdAt,
      projectId: id,
      serverId: locations[0].serverId,
      folderPath: path,
      isGitRepository: git.has(path)
    }
    const project = {
      id,
      createdAt,
      name: posix.basename(path),
      origin: "codevisor",
      locations: [location]
    }
    data.nav.projects.push(project)
    data.nav.eventCursor++
    return project
  }
  data.directories = async (method, route, body) => {
    const [operation, params] = route.split("?")
    const options = new URLSearchParams(params)
    if (method === "GET") {
      reads.push(route)
      if (route === "projects/recommendations?limit=12") {
        return { status: 200, value: fixture.recent ?? [] }
      }
      const path = options.get("path") ?? home
      if (!folders.has(path)) return { status: 404, value: {} }
      const value = list(path, options.get("showHidden") === "true")
      if (operation === "fs/entries") {
        value.entries = value.entries.map(({ name, path: child }) => ({
          name,
          path: child,
          isDirectory: true,
          isSymbolicLink: links.has(child)
        }))
      }
      await fixture.list?.(route, value)
      return { status: 200, value }
    }
    writes.push({ method, route, body })
    if (operation === "projects") {
      if (fixture.reject) return { status: 409, value: {} }
      const project = register(body.folderPath)
      return fixture.result?.(project) ?? { status: 201, value: project }
    }
    if (operation === "fs/mkdir") {
      folders.add(body.path)
      return fixture.created?.(body.path) ?? { status: 201, value: { path: body.path } }
    }
    throw new Error("Unrecognized directory test request")
  }
  return Object.assign(fixture, { register })
}
