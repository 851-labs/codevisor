import assert from "node:assert/strict"
import { test } from "node:test"

import { projectUpdates } from "./updates.mjs"

function harness(id, fields = {}) {
  return { id, name: id, ...fields }
}

function run(state, harnessIds, currentHarnessId) {
  return { state, harnessIds, currentHarnessId, pausing: 0, startedAt: "2026-01-01T00:00:00Z" }
}

test("available harnesses keep catalog order and expose only the local display fields", () => {
  const catalog = [
    harness("opencode", {
      name: "OpenCode",
      enabled: false,
      settings: { global: { installed: true, enabled: false } },
      auth: { accounts: [{ email: "private@example.org" }], notice: { message: "private" } },
      readiness: { state: "ready", path: "/private/bin", version: "private" },
      lifecycle: { phase: "idle", terminalId: "private", log: "private" },
      updateInfo: {
        updateAvailable: true,
        installedVersion: "1.2.3",
        latestVersion: "v2.0.0-beta.2+build.4",
        notes: "private",
        source: "private",
        installOrigin: "private"
      }
    }),
    harness("current", {
      updateInfo: { updateAvailable: false, installedVersion: "1", latestVersion: "2" }
    }),
    harness("removed", {
      readiness: { state: "ready" },
      settings: { global: { installed: false }, override: { installed: true } },
      updateInfo: { updateAvailable: true, installedVersion: "1" }
    }),
    harness("custom:tool", {
      settings: { global: { installed: true } },
      updateInfo: { updateAvailable: true }
    }),
    harness("codex", {
      name: " Codex ",
      auth: false,
      readiness: { state: "unavailable" },
      updateInfo: { updateAvailable: true, latestVersion: "2.0" }
    }),
    harness("other", { updateAvailable: true, server: {}, sandboxes: [], account: {} })
  ]
  const original = structuredClone(catalog)

  assert.deepEqual(projectUpdates(catalog), {
    count: 2,
    installing: false,
    items: [
      {
        id: "opencode",
        name: "OpenCode",
        installed: "1.2.3",
        latest: "v2.0.0-beta.2+build.4",
        available: true,
        active: false
      },
      { id: "codex", name: "Codex", installed: "", latest: "2.0", available: true, active: false }
    ]
  })
  assert.deepEqual(catalog, original)
})

test("active lifecycle work survives a missing version and an uninstalled preference", () => {
  for (const phase of ["pendingUpdate", "installing", "updating", "uninstalling"]) {
    const row = harness("pi", {
      settings: { global: { installed: false } },
      lifecycle: { phase, targetVersion: "9.0", error: "private" }
    })
    assert.deepEqual(projectUpdates([row]), {
      count: 0,
      installing: true,
      items: [{ id: "pi", name: "pi", installed: "", latest: "", available: false, active: true }]
    })
  }
})

test("the updating run activates only its exact current ID and lifecycle work stays active", () => {
  const catalog = [
    harness("waiting", { lifecycle: { phase: "pendingUpdate" } }),
    harness("finished", { lifecycle: { phase: "idle" } }),
    harness("current", {
      settings: { global: { installed: false } },
      updateInfo: { updateAvailable: true, installedVersion: "1" }
    }),
    harness("outside", {
      lifecycle: { phase: "installing" },
      updateInfo: { updateAvailable: false, installedVersion: "2", latestVersion: "2" }
    })
  ]
  const progress = run("updating", ["finished", "current", "waiting"], "current")
  const original = structuredClone(progress)
  const result = projectUpdates(catalog, progress)

  assert.equal(result.installing, true)
  assert.equal(result.count, 1)
  assert.deepEqual(result.items, [
    { id: "waiting", name: "waiting", installed: "", latest: "", available: false, active: true },
    { id: "current", name: "current", installed: "1", latest: "", available: true, active: true },
    { id: "outside", name: "outside", installed: "2", latest: "2", available: false, active: true }
  ])
  assert.deepEqual(progress, original)
})

test("pausing and continuing use exact catalog identities and respect failed updates", () => {
  const catalog = [
    harness("pi"),
    harness("amp"),
    harness("legacy", { lifecycle: { phase: "failed", error: "private" } }),
    harness("retry", {
      lifecycle: { phase: "failed", failedPhase: "updating", error: "private" },
      updateInfo: { updateAvailable: true }
    }),
    harness("other", { lifecycle: { phase: "failed", failedPhase: "installing" } })
  ]
  for (const state of ["pausing", "continuing"]) {
    const progress = run(state, ["other", "legacy", "retry", "AMP", "missing", "pi"])
    assert.deepEqual(projectUpdates(catalog, progress), {
      count: 1,
      installing: true,
      items: [
        { id: "pi", name: "pi", installed: "", latest: "", available: false, active: true },
        { id: "retry", name: "retry", installed: "", latest: "", available: true, active: false },
        { id: "other", name: "other", installed: "", latest: "", available: false, active: true }
      ]
    })
  }
})

test("machine progress alone never creates a harness row", () => {
  const catalog = [harness("pi")]
  for (const state of ["restarting", "holding", "updating"]) {
    assert.deepEqual(projectUpdates(catalog, run(state, ["pi"])), {
      count: 0,
      installing: true,
      items: []
    })
  }
  assert.deepEqual(projectUpdates([], run("pausing", [])), {
    count: 0,
    installing: true,
    items: []
  })
  assert.deepEqual(projectUpdates(catalog, run("idle", [])), {
    count: 0,
    installing: false,
    items: []
  })
})

test("invalid IDs and case collisions fail even when a duplicate would be filtered out", () => {
  const available = harness("codex", { updateInfo: { updateAvailable: true } })
  for (const id of [
    "codex",
    "CODEX",
    "",
    ".",
    "..",
    "a/b",
    "a\\b",
    "a|b",
    " x",
    "x\n",
    "Cloud:x",
    "custom:",
    "a".repeat(129),
    null,
    42
  ]) {
    assert.throws(() => projectUpdates([available, harness(id, { name: "Other" })]))
    assert.throws(() => projectUpdates([available], run("pausing", ["codex", id])))
  }
})

test("catalogs and run membership lists reject overflow instead of truncating", () => {
  const ids = Array.from({ length: 256 }, (_, index) => "h" + index)
  const catalog = ids.map((id) => harness(id))
  assert.equal(projectUpdates(catalog, run("pausing", ids)).items.length, 256)
  assert.throws(() => projectUpdates([...catalog, harness("extra")]))
  assert.throws(() => projectUpdates(catalog, run("pausing", [...ids, "extra"])))
})

test("malformed catalogs and runs cannot produce an empty success", () => {
  for (const catalog of [null, {}, { harnesses: [] }, [null], [[]]])
    assert.throws(() => projectUpdates(catalog))

  for (const progress of [
    [],
    { state: "idle" },
    { state: "pausing", harnessIds: "pi" },
    run("unknown", []),
    run("updating", ["pi"], "PI"),
    run("updating", ["pi"], 1)
  ])
    assert.throws(() => projectUpdates([], progress))
})

test("malformed update data invalidates the entire result without disclosing input", () => {
  const available = harness("pi", { updateInfo: { updateAvailable: true } })
  for (const fields of [
    { name: "" },
    { name: "tool\u202eprivate" },
    { name: "private@example.org" },
    { name: "x".repeat(257) },
    { settings: [] },
    { settings: { global: "private" } },
    { settings: { global: { installed: "false" } } },
    { lifecycle: {} },
    { lifecycle: { phase: "unknown" } },
    { lifecycle: { phase: "failed", failedPhase: true } },
    { updateInfo: null },
    { updateInfo: [] },
    { updateInfo: {} },
    { updateInfo: { updateAvailable: "true" } },
    { updateInfo: { updateAvailable: 0 } },
    { updateInfo: { updateAvailable: false, installedVersion: 1 } },
    { updateInfo: { updateAvailable: true, latestVersion: "1\nprivate" } },
    { updateInfo: { updateAvailable: true, installedVersion: "/private/bin" } },
    { updateInfo: { updateAvailable: true, latestVersion: "1".repeat(129) } }
  ]) {
    assert.throws(() => projectUpdates([available, harness("other", fields)]), {
      message: "Invalid worktree update data"
    })
  }
})
