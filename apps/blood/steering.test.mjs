import assert from "node:assert/strict"
import { test } from "node:test"

import { steeringCatalog } from "./steering.mjs"

const main = { harnessId: "codex", harnessAccountId: "local-account" }
const second = { harnessId: "claude-code" }

function capability({ harnessId, harnessAccountId }) {
  const auth = harnessAccountId ? { activeAccountId: harnessAccountId } : undefined
  return {
    harness: { id: harnessId, readiness: { state: "ready" }, enabled: true, auth },
    configOptions: [],
    supportsSteering: true
  }
}

function inspect(catalog, { harnessId }) {
  return catalog.begin("capabilities?cwd=%2Fproject&harnessId=" + harnessId + "&config.model=fast")
}

for (const first of [true, false]) {
  test("unrelated harness lookups can finish " + (first ? "in order" : "in reverse order"), () => {
    const catalog = steeringCatalog()
    const left = inspect(catalog, main)
    const right = inspect(catalog, second)
    if (first) left({ harnesses: [capability(main)] })
    right({ harnesses: [capability(second)] })
    if (!first) left({ harnesses: [capability(main)] })
    assert.equal(catalog.supports(main), true)
    assert.equal(catalog.supports(second), true)
  })

  test(
    "a scoped inspection replaces only its own part of a " +
      (first ? "fast" : "slow") +
      " global catalog",
    () => {
      const catalog = steeringCatalog()
      const global = catalog.begin("capabilities")
      const local = inspect(catalog, main)
      const ready = { harnesses: [capability(main), capability(second)] }
      if (first) global(ready)
      local({ harnesses: [{ ...capability(main), supportsSteering: false }] })
      if (!first) global(ready)
      assert.equal(catalog.supports(main), false)
      assert.equal(catalog.supports(second), true)
    }
  )
}

test("a global refresh revokes stale providers including outstanding capabilities", () => {
  const catalog = steeringCatalog()
  const stale = inspect(catalog, main)
  inspect(catalog, second)({ harnesses: [capability(second)] })
  const refresh = catalog.begin("capabilities")
  assert.equal(catalog.supports(second), false)
  refresh({ harnesses: [] })
  stale({ harnesses: [capability(main)] })
  assert.equal(catalog.supports(main), false)
})

test("older responses cannot restore steering for another account", () => {
  const catalog = steeringCatalog()
  const stale = inspect(catalog, main)
  const changed = { ...main, harnessAccountId: "other" }
  inspect(catalog, changed)({ harnesses: [capability(changed)] })
  stale({ harnesses: [capability(main)] })
  assert.equal(catalog.supports(main), false)
  assert.equal(catalog.supports(changed), true)
  assert.equal(catalog.begin("sync/settings"), undefined)
  assert.equal(catalog.supports(changed), true)
})

test("only current, unique, successfully inspected capabilities enable steering", () => {
  const row = capability(main)
  const catalog = steeringCatalog()
  for (const harnesses of [
    undefined,
    [],
    [row, row],
    [{ ...row, supportsSteering: undefined }],
    [{ ...row, inspectionFailed: true }],
    [{ ...row, unappliedConfigSelections: { model: "missing" } }],
    [{ ...row, harness: { ...row.harness, enabled: false } }],
    [{ ...row, harness: { ...row.harness, readiness: { state: "offline" } } }]
  ]) {
    inspect(catalog, main)({ harnesses: [row] })
    assert.equal(catalog.supports(main), true)
    const superseded = inspect(catalog, main)
    inspect(catalog, main)({ harnesses })
    superseded({ harnesses: [row] })
    assert.equal(catalog.supports(main), false)
  }
})
