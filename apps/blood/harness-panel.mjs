import { randomUUID } from "node:crypto"

import { revision, toggleHarness } from "./harness-toggle.mjs"
import { projectHarnesses } from "./harnesses.mjs"

function validDocument(value, namespace) {
  return value?.namespace === namespace && Array.isArray(value.entries)
}

export function harnessPanel({ serverId, verify, get, put, refresh }) {
  const deviceId = randomUUID()
  const available = new Map()
  let saving = false

  async function list(route) {
    if (route !== "@harnesses" && route !== "@harness-refresh")
      throw new Error("Unknown harness route")
    available.clear()
    await verify()
    const [preferences, reports] = await Promise.all([
      get("sync/harnesses"),
      get("sync/harness-readiness")
    ])
    if (!validDocument(preferences, "harnesses") || !validDocument(reports, "harness-readiness"))
      throw new Error("Invalid worktree harness report")
    const harnesses = projectHarnesses(serverId, preferences, reports)
    await verify()
    if (put) {
      const entries = new Map(
        preferences.entries.filter(Boolean).map((entry) => [entry.key, entry])
      )
      for (const h of harnesses) {
        const original = entries.get(h.id)
        if (!original?.timestamp) continue
        const token = revision(original)
        h.revision = token
        available.set(h.id, { revision: token, enabled: h.enabled })
      }
    }
    if (route === "@harness-refresh") refresh()
    return { route, ok: true, harnesses }
  }

  async function change(line) {
    const route = "@toggle"
    const failed = { route, ok: false }
    if (!put || saving || !line.startsWith("@toggle:") || line.length > 1024) return failed
    saving = true
    let attempted = false
    try {
      const request = JSON.parse(line.slice(8))
      const row = available.get(request.id)
      if (!row || row.revision !== request.revision || row.enabled === request.enabled)
        return failed
      available.clear()
      await verify()
      const result = await toggleHarness({
        get,
        put: async (path, body) => {
          await verify()
          attempted = true
          return put(path, body)
        },
        deviceId,
        request
      })
      await verify()
      return {
        route,
        ok: true,
        harness: result.id,
        enabled: result.enabled,
        revision: result.revision
      }
    } catch {
      return failed
    } finally {
      saving = false
      if (attempted) refresh()
    }
  }
  return { list, change }
}
