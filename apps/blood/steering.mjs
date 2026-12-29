import { builtInHarness } from "./delivery-rules.mjs"
import { checkedScope } from "./launch-config.mjs"

export function steeringCatalog() {
  let generation = 0
  let global = 0
  const scoped = new Map()
  const support = new Map()

  function begin(path) {
    if (path !== "capabilities" && !path.startsWith("capabilities?")) return undefined
    const harness = new URLSearchParams(path.split("?")[1]).get("harnessId")
    const current = ++generation
    if (harness) {
      if (!builtInHarness(harness)) return undefined
      scoped.set(harness, current)
      support.delete(harness)
    } else {
      global = current
      scoped.clear()
      support.clear()
    }
    return (result) => {
      if (current < global || !Array.isArray(result?.harnesses)) return
      const rows = result.harnesses
      if (rows.length > 256) return
      for (const row of rows) {
        const id = row?.harness?.id
        if (!builtInHarness(id) || (harness && id !== harness)) continue
        if (scoped.get(id) > current) continue
        if (row.supportsSteering !== true || row.harness.readiness?.state !== "ready") continue
        try {
          const scope = checkedScope(result, id)
          support.set(id, scope.account)
        } catch {
          support.delete(id)
        }
      }
    }
  }

  function supports({ harnessId, harnessAccountId }) {
    return support.has(harnessId) && support.get(harnessId) === harnessAccountId
  }

  return { begin, supports }
}
