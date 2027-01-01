import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"

import { harnessList, navigation, serverId } from "./records.mjs"
import { settingsRoutes, syncedSettings } from "./settings.mjs"
import { machines } from "./world.mjs"

const samples = (name) =>
  readFile(new URL(`../../apps/client/samples/${name}.blood`, import.meta.url), "utf8")

test("settings use the client's skills, plugins and sandbox profiles", async () => {
  const extensions = await samples("extensions")
  const provider = await samples("sandbox/provider")
  const machine = { deviceId: "this-mac" }
  const library = settingsRoutes["/v1/skills"](machine)
  assert.equal(typeof library.dir, "string")
  for (const { name, description, directoryName } of library.skills) {
    assert.ok(extensions.includes(`skill("${name}", "${description}")`))
    assert.ok(settingsRoutes[`/v1/skills/${directoryName}`]().content.includes(`name: ${name}`))
  }
  for (const { id, name } of settingsRoutes["/v1/mcps"](machine)) {
    assert.ok(extensions.includes(`server("${id}", "${name}"`))
  }
  for (const { id, name } of settingsRoutes["/v1/sandbox-profiles"](machine).profiles) {
    assert.ok(provider.includes(`("${id}", "${name}")`))
  }
  const empty = { ...machine, emptySettings: true }
  assert.deepEqual(settingsRoutes["/v1/skills"](empty), { dir: "", skills: [] })
  assert.deepEqual(settingsRoutes["/v1/mcps"](empty), [])
  assert.deepEqual(settingsRoutes["/v1/sandbox-profiles"](empty), { profiles: [] })
})

test("the status on each settings row comes from that machine's report", () => {
  const readiness = syncedSettings("mcp-readiness", [])
  for (const machine of machines) {
    const row = readiness.find((item) => item.key === serverId(machine))
    const listed = settingsRoutes["/v1/mcps"](machine)
    assert.deepEqual(
      row.value.servers.map(({ name, state }) => [name, state]),
      listed.map(({ name, enabled }) => [name, enabled ? "ready" : "disabled"])
    )
  }
  const harnesses = syncedSettings("harness-readiness", [])
  const studio = harnesses.find((item) => item.key === "server-mac-studio")
  assert.equal(
    studio.value.harnesses.find((item) => item.id === "claude-code").state,
    "signInRequired"
  )
})

test("empty projects have no sessions or panes left from the populated fixture", () => {
  for (const machine of machines) {
    const state = navigation({ ...machine, emptyProjects: true })
    for (const key of ["projects", "sessions", "workspaces", "panes"])
      assert.deepEqual(state[key], [])
  }
})

test("the Codex account list offers its own login method", () => {
  const host = machines.find((machine) => machine.deviceId === "this-mac")
  const list = harnessList({ ...host, fleet: true })
  assert.equal(list.find((h) => h.id === "codex").auth.loginMethods[0].id, "chatgpt")
  assert.equal(list.find((h) => h.id === "claude-code").auth.loginMethods[0].id, "claude")
})

test("the provider sheet receives complete harness records", () => {
  const list = harnessList({ deviceId: "this-mac", withProviders: true })
  assert.ok(list.some(({ id }) => id === "pi"))
  for (const row of list) assert.ok(row.symbolName)
})
