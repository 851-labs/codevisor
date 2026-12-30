import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { action, finish, line, page, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }

function user(harnessId, id, label, active) {
  return {
    harnessId,
    id,
    profileKind: active ? "default" : "managed",
    label,
    isActive: active,
    authState: "authenticated",
    canLogin: true,
    canLogout: false
  }
}

async function openPanel(t, id) {
  const title = { pi: "Pi", codex: "Codex", opencode: "OpenCode" }[id]
  const harness = {
    id,
    name: title,
    source: "registry",
    enabled: true,
    desiredEnabled: true,
    readiness: { state: "ready", path: "/private/local/bin", version: "1.2.3" },
    settings: { global: { installed: true, enabled: true } },
    auth: { supportsMultipleAccounts: id !== "pi" }
  }
  const accounts = [user(id, "main-profile", "Home", true), user(id, "work-profile", "Work", false)]
  const base = "/v1/harnesses/" + id + "/accounts"
  const activation = base + "/work-profile/activate"
  const routes = {
    "GET /v1/harnesses/codex/bundled-app": () => ({ status: 200, body: {} }),
    "GET /v1/harnesses?include=lifecycle": () => ({ status: 200, body: [harness] }),
    ["GET " + base]: () => ({ status: 200, body: accounts }),
    ["POST " + activation]: (body) => {
      assert.deepEqual(body, {})
      for (const entry of accounts) entry.isActive = entry.id === "work-profile"
      return { status: 200, body: accounts }
    }
  }
  const server = await managedServer(t, { routes })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const { open } = client
  const root = await page(open, start("harnesses"))
  const details = await page(open, action(root, "Details"))
  const writes = () => server.requests.filter((path) => !path.startsWith("GET "))
  assert.ok(!server.requests.includes("GET " + base))
  assert.deepEqual(writes(), [])
  const label = { pi: "Providers", codex: "Accounts", opencode: "Profiles" }[id]
  const manage = action(details, "Manage " + label)
  return { accounts, routes, open, base, activation, writes, manage, harness }
}

test(
  "an interactive harness account switch requires explicit confirmation and a fresh roster",
  posix,
  async (t) => {
    const f = await openPanel(t, "codex")
    const accounts = await page(f.open, f.manage)
    const use = action(accounts, "Use")
    assert.equal(use.confirmed, true)
    assert.equal((await f.open(line({ ...use, confirmed: false }))).ok, false)
    assert.deepEqual(f.writes(), [])
    const selected = await page(f.open, use)
    const row = selected.groups[0].rows.find((r) => r.title === "Work")
    assert.equal(row.value, "Active")
    assert.equal((await f.open(line(use))).ok, false)
    assert.deepEqual(f.writes(), ["POST " + f.activation])
    assert.doesNotMatch(JSON.stringify(selected), /private|work-profile/)
  }
)

test(
  "a new local harness version invalidates an open account switch before any write",
  posix,
  async (t) => {
    const f = await openPanel(t, "codex")
    const accounts = await page(f.open, f.manage)
    f.harness.readiness.version = "1.2.4"
    const reply = await finish(f.open, action(accounts, "Use"))
    assert.equal(reply.ok, false)
    assert.deepEqual(f.writes(), [])
  }
)

test(
  "OpenCode follows the selected profile to its providers and back without switching accounts",
  posix,
  async (t) => {
    const f = await openPanel(t, "opencode")
    f.routes["GET " + f.base + "/main-profile/providers"] = () => ({
      status: 200,
      body: [
        {
          id: "example",
          name: "Example",
          methods: [{ type: "api", label: "API key" }],
          credentialType: "api",
          accountLabel: "private email"
        }
      ]
    })
    const accounts = await page(f.open, f.manage)
    const providers = await page(f.open, action(accounts, "Providers"))
    assert.equal(providers.groups[0].rows[0].title, "Example")
    assert.doesNotMatch(JSON.stringify(providers), /private email|main-profile/)
    const back = await page(f.open, { ...start("harnesses"), token: providers.token })
    assert.equal(back.title, accounts.title)
    assert.deepEqual(f.writes(), [])
  }
)

test(
  "OpenCode creates and renames a managed profile through the installed settings bridge",
  posix,
  async (t) => {
    const f = await openPanel(t, "opencode")
    f.routes["POST " + f.base] = ({ label }) => {
      const profile = user("opencode", "design-id", label, false)
      f.accounts.push(profile)
      return { status: 201, body: profile }
    }
    f.routes["POST " + f.base + "/design-id/activate"] = () => {
      for (const account of f.accounts) account.isActive = account.id === "design-id"
      return { status: 200, body: f.accounts }
    }
    f.routes["PATCH " + f.base + "/design-id"] = ({ label }) => {
      const profile = f.accounts.at(-1)
      profile.label = label
      return { status: 200, body: profile }
    }
    const accounts = await page(f.open, f.manage)
    const form = await page(f.open, action(accounts, "New Profile…"))
    const create = action(form, "Add")
    create.fields[0].value = "Design"
    const added = await page(f.open, create)
    const rename = await page(f.open, action(added, "Rename…"))
    assert.equal(rename.fields[0].value, "Design")
    const change = action(rename, "Rename")
    change.fields[0].value = "Editorial"
    const renamed = await page(f.open, change)
    assert.ok(
      renamed.groups[0].rows.some((row) => row.title === "Editorial" && row.value === "Active")
    )
    assert.deepEqual(f.writes(), [
      "POST " + f.base,
      "POST " + f.base + "/design-id/activate",
      "PATCH " + f.base + "/design-id"
    ])
  }
)

test(
  "Pi reads and refreshes configured providers only from its own detail page",
  posix,
  async (t) => {
    const f = await openPanel(t, "pi")
    const provider = { id: "anthropic", name: "Anthropic", methods: ["oauth"] }
    f.routes["GET /v1/harnesses/pi/providers"] = () => ({ status: 200, body: [provider] })
    const first = await page(f.open, f.manage)
    assert.equal(first.groups[0].title, "Not configured")
    provider.credentialType = "oauth"
    const updated = await page(f.open, action(first, "Refresh"))
    assert.equal(updated.groups[0].title, "Configured")
    assert.equal(updated.groups[0].rows[0].value, "Provider Account")
    assert.deepEqual(f.writes(), [])
  }
)

test(
  "removing an OpenCode profile asks for confirmation and leaves the default intact",
  posix,
  async (t) => {
    const f = await openPanel(t, "opencode")
    const path = f.base + "/work-profile"
    f.routes["DELETE " + path] = (body) => {
      assert.equal(body, undefined)
      f.accounts.pop()
      return { status: 204 }
    }
    const accounts = await page(f.open, f.manage)
    const edit = await page(f.open, action(accounts, "Manage…"))
    const remove = action(edit, "Remove")
    assert.equal(remove.confirmed, true)
    assert.deepEqual(f.writes(), [])
    const final = await page(f.open, remove)
    assert.equal(final.groups[0].rows.length, 1)
    assert.equal(final.groups[0].rows[0].value, "Active")
    assert.deepEqual(f.writes(), ["DELETE " + path])
  }
)

test(
  "the local OpenCode page distinguishes shared profiles and keeps local removal away from them",
  posix,
  async (t) => {
    const f = await openPanel(t, "opencode")
    f.accounts[1].id = "shared-9ec11147-e513-423a-a37b-2d90abca34e5"
    const panel = await page(f.open, f.manage)
    const profile = panel.groups[0].rows[1]
    assert.match(profile.detail, /Shared/)
    assert.deepEqual(
      profile.actions.map((a) => a.title),
      ["Providers", "Use"]
    )
    assert.match(profile.actions[1].confirm, /other machines/)
    assert.deepEqual(f.writes(), [])
  }
)
