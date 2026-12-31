import { accountFixture } from "./settings-account-fixture.mjs"

export const catalogPath = "harnesses?include=lifecycle"

export function machineHarnesses(data, id = "claude-code", title = "Claude Code") {
  const f = accountFixture(id, title)
  const accountPath = "harnesses/" + id + "/accounts"
  const base = "harnesses/" + id
  f.reads = []
  f.signedIn()
  f.row.label = "Personal"
  f.rows.push({ ...f.row, id: "work", label: "Work", isActive: false })
  f.harness.enabled = true
  f.harness.settings = { global: { installed: true, enabled: true } }
  f.harness.readiness.version = "2.1.0"
  f.others = [
    {
      id: "gemini",
      name: "Gemini CLI",
      source: "registry",
      enabled: false,
      desiredEnabled: false,
      readiness: { state: "unavailable", detail: "Private diagnostic" },
      installMethods: [
        {
          id: "npm",
          kind: "npm",
          label: "npm",
          available: true,
          recommended: true,
          command: "example installer"
        }
      ]
    }
  ]
  data.harnessSettings = async (method, path, body) => {
    if (method === "GET") f.reads.push(path)
    else f.writes.push({ method, path, body })
    if (f.offline) return { status: 503, value: {} }
    if (path === catalogPath || path === "harnesses/rescan" || path === "harnesses/check-updates")
      return { status: 200, value: await f.get(catalogPath) }
    if (method === "GET" && path === accountPath)
      return { status: 200, value: structuredClone(f.rows) }
    if (method === "PATCH" && path === base) {
      f.harness.settings.global.enabled = body.enabled
      f.harness.enabled = body.enabled
      f.harness.desiredEnabled = body.enabled
      const [h] = await f.get(catalogPath)
      return { status: 200, value: h }
    }
    if (method === "POST" && path.startsWith(accountPath + "/") && path.endsWith("/activate")) {
      const wanted = path.split("/").at(-2)
      if (!f.skip) for (const row of f.rows) row.isActive = row.id === wanted
      return { status: 200, value: structuredClone(f.rows) }
    }
    if (method === "POST" && path === "harnesses/gemini/install") {
      f.others[0].lifecycle = { phase: "installing", methodId: body.methodId }
      return { status: 202, value: { accepted: true, queued: false } }
    }
    if (id === "opencode" && method === "DELETE" && path === accountPath + "/work") {
      f.rows = f.rows.filter((row) => row.id !== "work")
      return { status: 204 }
    }
    return { status: 404, value: {} }
  }
  return f
}
