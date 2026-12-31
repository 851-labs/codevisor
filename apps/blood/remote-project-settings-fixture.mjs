export const projectBranches = "projects/project/git/branches"
export const cloneLocation = "projects/clone-settings"
export const volume = "/Volumes/Studio SSD"
export const base = { remote: "origin", branch: "main" }
export const release = { remote: "origin", branch: "release/2026" }

function ok(value) {
  return { status: 200, value: structuredClone(value) }
}

export function projectSettingsFixture(data) {
  const state = {
    reads: [],
    writes: [],
    storage: {
      diskId: "home",
      connected: true,
      disks: [
        {
          id: "home",
          name: "Internal SSD",
          kind: "internal",
          folder: "/Users/fern/Worktrees",
          freeBytes: 64000000000
        },
        {
          id: volume,
          name: "Studio SSD",
          kind: "external",
          folder: volume + "/codevisor",
          freeBytes: 1250000000000
        }
      ]
    },
    folders: { baseFolder: "/Users/fern/Projects", defaultBaseFolder: "/Users/fern/Codevisor" },
    branches: [
      { ...base, isDefault: true },
      { ...release, isDefault: false },
      { remote: "origin", branch: "draft", isDefault: false }
    ]
  }
  data.projectSettings = (method, path, body) => {
    if (method === "GET") {
      state.reads.push(path)
      if (path === "storage" && state.storage) return ok(state.storage)
      if (path === "fs/list") return ok({ path: "/Users/fern" })
      if (path === cloneLocation) return ok(state.folders)
      if (path === projectBranches) return ok(state.branches)
      return { status: 404, value: {} }
    }
    state.writes.push({ method, path, body })
    if (state.reject) return { status: 409, value: {} }
    if (method === "PUT" && path === "storage") {
      state.storage.move = {
        diskId: body.diskId,
        state: "copying",
        totalBytes: 500000000,
        copiedBytes: 125000000
      }
      return ok(state.storage)
    }
    if (method === "DELETE" && path === "storage/move") {
      delete state.storage.move
      return ok(state.storage)
    }
    if (method === "PUT" && path === cloneLocation) {
      state.folders.baseFolder =
        body.baseFolder?.replace(/^~\/?/, "/Users/fern/").replace(/\/$/, "") ??
        state.folders.defaultBaseFolder
      return ok(state.folders)
    }
    if (method === "PATCH" && path === "projects/project") {
      const project = data.nav.projects.find((p) => p.id === "project")
      project.worktreeBase = body.worktreeBase
      data.nav.eventCursor++
      return ok(project)
    }
    return { status: 400, value: {} }
  }
  return state
}
