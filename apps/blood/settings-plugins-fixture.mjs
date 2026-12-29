export const createdAt = "2026-01-02T03:04:05.000Z"
const laptop = { id: "local", name: "Mac", online: true, isCurrent: true }
export const desktop = { id: "remote", name: "Studio", online: false, isCurrent: false }
export const browser = { managedAvailable: true, chromeAvailable: true, chromeConnected: false }

export function installed(overrides = {}) {
  return {
    id: "service/a ?#%",
    name: "Issues",
    kind: "managed",
    canEdit: true,
    canRemove: true,
    transport: "http",
    url: "https://private.invalid",
    args: [],
    enabled: true,
    authType: "oauth",
    connectionState: "connected",
    toolCount: 2,
    createdAt,
    updatedAt: createdAt,
    ...overrides
  }
}

export function builtin(id, kind, name) {
  return installed({
    id,
    kind,
    name,
    transport: "stdio",
    url: undefined,
    authType: "none",
    canEdit: false,
    canRemove: false
  })
}

export function bundled() {
  return installed({
    catalogId: "dev.example/issues",
    catalogVersion: "1.2.3",
    transport: "stdio",
    command: "codevisor-plugin",
    args: ["dev.example/issues"],
    url: undefined,
    authType: "none",
    capabilities: {
      tools: [{ name: "Find", description: "Find issues", app: true, effects: "read" }],
      skills: [{ name: "Triage" }],
      panes: [{ type: "board", title: "Board", resourceUri: "ui://private" }],
      events: [{ name: "Updated" }],
      ingress: [{ name: "Hooks", route: "private" }]
    }
  })
}

export function fake(...servers) {
  const reads = []
  const writes = []
  const data = {
    mcps: servers,
    machines: { machines: [laptop] },
    "sync/mcp-overlays": { namespace: "mcp-overlays", entries: [] },
    "browser-use": browser
  }
  const state = {
    reads,
    writes,
    data,
    refreshes: 0,
    info: { kind: "local", id: "local", machineId: "hardware", version: "dev" },
    get: async (path) => {
      reads.push(path)
      if (!Object.hasOwn(data, path)) throw new Error("private server message")
      return structuredClone(data[path])
    },
    write: async (method, path, body, status = 200) => {
      writes.push({ method, path, body, status })
      return state.reply()
    },
    refresh: () => {
      state.refreshes++
    }
  }
  return state
}
