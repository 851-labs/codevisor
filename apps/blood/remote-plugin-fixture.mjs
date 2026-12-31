import { builtin, bundled, fake } from "./settings-plugins-fixture.mjs"

export const catalog = "plugins/catalog"
export const entryPath = catalog + "/dev.example%2Fissues"
export const pluginPath = "mcps/" + encodeURIComponent(bundled().id)

export function remotePlugins(data) {
  const computer = { ...builtin("computer", "computerUse", "Computer Use"), enabled: false }
  const browser = builtin("browser", "browserUse", "Browser Use")
  const f = fake(bundled(), computer, browser)
  const entry = {
    id: "dev.example/issues",
    name: "Issues",
    publisher: "dev.example",
    description: "Track issues",
    version: "1.2.3",
    source: "first-party",
    transport: "stdio",
    install: { kind: "bundled" },
    capabilities: bundled().capabilities
  }
  f.data[catalog] = { entries: [entry] }
  f.data[entryPath] = entry
  data.pluginSettings = async (method, path, body) => {
    if (f.offline) return { status: 503, value: {} }
    if (method === "GET") {
      if (!Object.hasOwn(f.data, path)) return { status: 404, value: {} }
      return { status: 200, value: await f.get(path) }
    }
    f.writes.push({ method, path, body })
    const plugin = f.data.mcps.find(
      (item) => "mcps/" + encodeURIComponent(item.id) === path.split("/").slice(0, 2).join("/")
    )
    if (method === "DELETE" && plugin) {
      f.data.mcps.splice(f.data.mcps.indexOf(plugin), 1)
      return { status: 204 }
    }
    if (method === "PATCH" && plugin) {
      plugin.enabled = body.enabled
      return { status: 200, value: structuredClone(plugin) }
    }
    if (method === "PUT" && plugin && path.endsWith("/machine-state")) {
      f.data["sync/mcp-overlays"].entries = body.enabled
        ? []
        : [{ key: "enable|local|" + plugin.name, value: { enabled: false } }]
      return { status: 200, value: { enabled: body.enabled } }
    }
    if (method === "POST" && path === entryPath + "/install") {
      const service = bundled()
      f.data.mcps.push(service)
      return { status: 200, value: structuredClone(service) }
    }
    return { status: 400, value: {} }
  }
  return f
}
