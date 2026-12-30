import assert from "node:assert/strict"
import { test } from "node:test"

import { harnessAccounts } from "./settings-harness-accounts.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const root = "harnesses/opencode/accounts"
const catalog = "harnesses?include=lifecycle"

function account(id, label, overrides = {}) {
  return {
    id,
    harnessId: "opencode",
    label,
    profileKind: "managed",
    authState: "authenticated",
    isActive: false,
    canLogin: true,
    canLogout: false,
    ...overrides
  }
}

function fixture(id = "opencode", title = "OpenCode") {
  const info = { kind: "local", id: "local-server", machineId: "this-machine", version: "1" }
  const f = {
    id,
    title,
    info,
    current: { ...info },
    harness: {
      id,
      name: title,
      source: "registry",
      launchKind: "executable",
      enabled: true,
      desiredEnabled: true,
      readiness: { state: "ready", path: "/private/bin" }
    },
    multiple: true,
    rows: [
      account("original-id", "Existing OpenCode profile", {
        harnessId: id,
        profileKind: "default",
        isActive: true
      }),
      account("managed-id", "Work", { harnessId: id })
    ],
    writes: [],
    refreshes: 0,
    get: async (path) => {
      if (path === "info") return structuredClone(f.current)
      if (path === catalog) {
        const active = f.rows.find((row) => row.isActive) ?? f.rows[0]
        const auth = {
          state: active?.authState ?? "unavailable",
          activeAccountId: active?.id,
          accounts: f.rows,
          loginMethods: [],
          supportsMultipleAccounts: f.multiple
        }
        return structuredClone([{ auth, ...f.harness }])
      }
      if (path === "harnesses/" + id + "/accounts") return structuredClone(f.rows)
      throw new Error("Private path")
    },
    write: async (method, path, body, status) => {
      f.writes.push([method, path, body, status])
      return structuredClone(await f.reply(body))
    },
    refresh: () => {
      f.refreshes++
    },
    back: () => ({ title })
  }
  return f
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function action(page, title) {
  const found = page.actions.find((entry) => entry.title === title)
  assert.ok(found, "Missing " + title)
  return found
}

function select(f, id) {
  for (const item of f.rows) item.isActive = item.id === id
  f.rows.sort((a, b) => Number(b.isActive) - Number(a.isActive))
  return f.rows
}

async function form(f) {
  return action(await harnessAccounts(f), "New Profile…").run()
}

test("local accounts use supported identities and hide empty defaults and diagnostics", async () => {
  const f = fixture("codex", "Codex")
  const [first, second] = f.rows
  Object.assign(first, { authState: "unauthenticated", isActive: false })
  Object.assign(second, {
    isActive: true,
    email: "ada+test@example.org",
    authMethod: "Private method",
    organizationId: "private-org",
    detail: "Authorization: Bearer private",
    values: { key: "private" }
  })
  const other = (label, authState) =>
    account("private-" + authState, label, { harnessId: f.id, authState })
  f.rows.push(
    other("me@example.org", "notRequired"),
    other("API key ••••abcd", "expired"),
    other("/private/file", "checking"),
    other("sk-test", "unavailable"),
    other("private-error", "error"),
    other("Cookie: session", "unauthenticated")
  )
  const page = await harnessAccounts(f)
  assert.equal(page.title, "Codex Accounts")
  assert.deepEqual(
    rows(page).map((row) => row.detail),
    [
      "ada+test@example.org · Signed in",
      "Sign-in not required",
      "Sign-in expired",
      "Checking sign-in…",
      "Sign-in unavailable",
      "Couldn’t check sign-in",
      "Not signed in"
    ]
  )
  assert.equal(rows(page)[0].title, "Work")
  assert.equal(rows(page)[0].value, "Active")
  assert.equal(rows(page)[1].title, "me@example.org")
  assert.deepEqual(
    rows(page).flatMap((row) => row.actions.map((a) => a.title)),
    ["Use"]
  )
  assert.doesNotMatch(
    JSON.stringify(page),
    /private|managed-id|Authorization|sk-test|abcd|cookie|Existing OpenCode profile/i
  )
  assert.equal((await page.back()).title, "Codex")
})

test("only local multi-account harnesses offer switching", async () => {
  for (const [id, title] of [
    ["cursor", "Cursor"],
    ["codex", "Codex"]
  ]) {
    const f = fixture(id, title)
    f.multiple = id === "cursor"
    f.providers = () => assert.fail()
    const page = await harnessAccounts(f)
    assert.deepEqual(
      rows(page).flatMap((row) => row.actions),
      []
    )
    assert.deepEqual(
      page.actions.map((a) => a.title),
      ["Refresh"]
    )
  }
  const f = fixture("claude-code", "Claude Code")
  f.rows = []
  assert.equal(rows(await harnessAccounts(f))[0].title, "No accounts")
  await assert.rejects(harnessAccounts({ ...f, write: undefined }))
  f.info.kind = "remote"
  await assert.rejects(harnessAccounts(f))
  assert.deepEqual(f.writes, [])
})

test("switching requires service confirmation and verifies the newly selected account", async () => {
  const f = fixture("claude-code", "Claude Code")
  f.rows[1].email = "team@example.org"
  f.reply = () => select(f, "managed-id")
  const service = settingsService({ harnesses: harnessAccounts }, f)
  const page = await load(service, { ...open, tab: "harnesses" })
  const use = action(rows(page)[1], "Use")
  assert.match(use.confirm, /Work.*team@example.org.*existing chats/)
  assert.deepEqual(service(line(click(page, use.id))), rejected)
  assert.deepEqual(f.writes, [])
  const selected = await load(service, click(page, use.id, { confirmed: true }))
  assert.equal(rows(selected)[0].value, "Active")
  assert.deepEqual(rows(selected)[0].actions, [])
  assert.deepEqual(f.writes, [
    ["POST", "harnesses/claude-code/accounts/managed-id/activate", {}, 200]
  ])
  assert.equal(f.refreshes, 1)
  assert.deepEqual(service(line(click(page, use.id, { confirmed: true }))), rejected)
})

test("OpenCode providers get the exact machine and profile, then return to a fresh list", async () => {
  const f = fixture()
  f.rows[0].authState = "unauthenticated"
  f.rows[1].label = "OpenCode profile aabbcc"
  f.rows[1].email = "unrelated@example.org"
  let args
  f.providers = (context) => {
    args = context
    return { title: "Providers", back: context.back }
  }
  const page = await harnessAccounts(f)
  const [first, second] = rows(page)
  assert.equal(first.title, "Default Profile")
  assert.deepEqual(
    first.actions.map((entry) => entry.title),
    ["Providers"]
  )
  assert.equal(second.title, "Profile 1")
  assert.doesNotMatch(JSON.stringify(page), /unrelated|aabbcc|managed-id/)
  assert.equal(second.actions.length, 3)
  const result = await action(second, "Providers").run()
  const { get, write, info, refresh, id, title } = f
  assert.deepEqual(args, {
    get,
    write,
    info,
    refresh,
    id,
    title,
    accountId: "managed-id",
    back: result.back
  })
  f.rows[1].label = "Updated"
  const refreshed = await result.back()
  assert.equal(rows(refreshed)[1].title, "Updated")
  const more = await action(rows(refreshed)[1], "Manage…").run()
  assert.deepEqual(
    more.actions.map((entry) => entry.title),
    ["Rename…", "Remove"]
  )
  assert.deepEqual(f.writes, [])
})

test("new OpenCode profiles are verified before the activation probe and selected after it", async () => {
  const f = fixture()
  f.reply = ({ label }) => {
    if (label) {
      const created = account("created-id", label, { authState: "unauthenticated" })
      f.rows.push(created)
      return created
    }
    Object.assign(f.rows[2], { authState: "notRequired", canLogin: false })
    return select(f, "created-id")
  }
  const service = settingsService({ harnesses: harnessAccounts }, f)
  const page = await load(service, { ...open, tab: "harnesses" })
  const editor = await load(service, click(page, action(page, "New Profile…").id))
  assert.deepEqual(
    editor.fields.map(({ key, value, required }) => ({ key, value, required })),
    [{ key: "label", value: "Profile 2", required: true }]
  )
  const add = action(editor, "Add")
  assert.match(add.confirm, /use this profile/)
  const saved = await load(
    service,
    click(editor, add.id, {
      confirmed: true,
      fields: [{ key: "label", value: "  Research  " }]
    })
  )
  assert.equal(rows(saved)[0].title, "Research")
  assert.equal(rows(saved)[0].value, "Active")
  assert.deepEqual(f.writes, [
    ["POST", root, { label: "Research" }, 201],
    ["POST", root + "/created-id/activate", {}, 200]
  ])
  assert.equal(f.refreshes, 2)
})

test("rename and destructive removal are scoped to managed OpenCode profiles", async () => {
  const f = fixture()
  const first = await harnessAccounts(f)
  assert.deepEqual(rows(first)[0].actions, [])
  const editor = await action(rows(first)[1], "Rename…").run()
  assert.equal(editor.fields[0].value, "Work")
  f.reply = ({ label }) => {
    f.rows[1].label = label
    return f.rows[1]
  }
  const renamed = await action(editor, "Rename").change({ label: " Personal " })
  const remove = action(rows(renamed)[1], "Remove")
  assert.ok(remove.destructive)
  assert.match(remove.confirm, /Personal.*provider credentials/)
  f.reply = () => {
    f.rows.pop()
  }
  const saved = await remove.change()
  assert.deepEqual(
    rows(saved).map((row) => row.title),
    ["Default Profile"]
  )
  assert.deepEqual(f.writes, [
    ["PATCH", root + "/managed-id", { label: "Personal" }, 200],
    ["DELETE", root + "/managed-id", undefined, 204]
  ])
  await assert.rejects(remove.change())
  assert.equal(f.writes.length, 2)
})

test("removing an active profile warns about deselection and respects an empty selection", async () => {
  const f = fixture()
  select(f, "managed-id")
  const remove = action(rows(await harnessAccounts(f))[0], "Remove")
  assert.match(remove.confirm, /active selection/)
  f.reply = () => {
    f.rows.shift()
  }
  const [remaining] = rows(await remove.change())
  assert.equal(remaining.value, "Inactive")
  assert.deepEqual(
    remaining.actions.map((a) => a.title),
    ["Use"]
  )
})

test("profile input rejects duplicates, empty names and secret or path-like values", async () => {
  const f = fixture()
  for (const label of [
    " ",
    " work ",
    "Default Profile",
    "Ｗork",
    "sk-abc",
    "/private",
    "Authorization: abc",
    "Bearer xyz",
    "managed-id"
  ]) {
    await assert.rejects(action(await form(f), "Add").change({ label }), /unique/)
  }
  assert.deepEqual(f.writes, [])
})

test("wrong, ambiguous and malformed routes fail closed", async () => {
  for (const patch of [
    { id: "ORIGINAL-ID" },
    { id: "../other" },
    { id: "default" },
    { harnessId: "pi" },
    { isActive: true },
    { profileKind: "default" },
    { isActive: "false" },
    { authState: "unknown" }
  ]) {
    const f = fixture()
    Object.assign(f.rows[1], patch)
    await assert.rejects(harnessAccounts(f), /verify accounts/)
  }
})

test("duplicate profile labels stay distinct in confirmations and a reorder invalidates the choice", async () => {
  const f = fixture()
  f.rows.push(account("other-id", "Work"))
  const [, first, second] = rows(await harnessAccounts(f))
  assert.notEqual(first.title, second.title)
  assert.ok(action(first, "Remove").confirm.includes(first.title))
  const rename = await action(second, "Rename…").run()
  const submit = action(rename, "Rename")
  assert.ok(submit.confirm.includes(second.title))
  f.rows.reverse()
  await assert.rejects(submit.change({ label: "Updated" }))
  assert.deepEqual(f.writes, [])
})

test("changed target, ownership, status or account roster blocks stale removal", async () => {
  for (const [target, patch] of [
    [(f) => f.current, { machineId: "other" }],
    [(f) => f.info, { id: "other" }],
    [(f) => f.harness, { lifecycle: { phase: "updating" } }],
    [(f) => f.harness.readiness, { path: "/private/replaced" }],
    [(f) => f, { multiple: false }],
    [(f) => f.rows[1], { email: "changed@example.org" }],
    [(f) => f.rows[1], { profileKind: "default" }],
    [(f) => f.rows[1], { label: "New" }],
    [(f) => f.rows[1], { authState: "expired" }],
    [(f) => f.rows[0], { isActive: false }]
  ]) {
    const f = fixture()
    const remove = action(rows(await harnessAccounts(f))[1], "Remove")
    Object.assign(target(f), patch)
    await assert.rejects(remove.change())
    assert.deepEqual(f.writes, [])
  }
})

test("a conflicting default profile in discovery blocks a managed account delete", async () => {
  const f = fixture()
  const remove = action(rows(await harnessAccounts(f))[1], "Remove")
  const conflict = { ...f.rows[1], profileKind: "default" }
  f.harness.auth = { supportsMultipleAccounts: true, accounts: [conflict] }
  await assert.rejects(remove.change())
  assert.deepEqual(f.writes, [])
})

test("refresh, stale provider links and concurrent writes cannot replay old actions", async () => {
  const f = fixture()
  let calls = 0
  f.providers = () => {
    calls++
  }
  const page = await harnessAccounts(f)
  const fresh = await action(page, "Refresh").run()
  await assert.rejects(action(rows(page)[1], "Use").change())
  f.rows[1].label = "Changed"
  await assert.rejects(action(rows(fresh)[1], "Providers").run())
  assert.equal(calls, 0)
  f.reply = () => select(f, "managed-id")
  const use = action(rows(await harnessAccounts(f))[1], "Use")
  const first = use.change()
  await assert.rejects(use.change())
  await first
  assert.equal(f.writes.length, 1)
})

test("uncertain creation never switches an unrelated account, retries or rolls back", async () => {
  for (const mode of ["duplicate", "wrong", "missing", "changed", "lost"]) {
    const f = fixture()
    f.reply = () => {
      const created = account("new-id", "Research", { authState: "unauthenticated" })
      if (mode === "duplicate") created.id = "managed-id"
      if (mode === "wrong") created.harnessId = "pi"
      if (mode !== "missing") f.rows.push(created)
      if (mode === "changed") f.current.id = "other"
      if (mode === "lost") throw new Error("Private error /private")
      return created
    }
    const add = action(await form(f), "Add")
    await assert.rejects(add.change({ label: "Research" }), /^Error: Couldn’t confirm/)
    await assert.rejects(add.change({ label: "Research" }))
    assert.equal(f.writes.length, 1)
    assert.equal(f.refreshes, 1)
  }
})

test("a lost activation response leaves the created profile intact without another write", async () => {
  const f = fixture()
  f.reply = ({ label }) => {
    if (!label) throw new Error("Private failure /private")
    const created = account("new-id", label, { authState: "unauthenticated" })
    f.rows.push(created)
    return created
  }
  const add = action(await form(f), "Add")
  await assert.rejects(add.change({ label: "Research" }), /^Error: Couldn’t confirm.*retrying\.$/)
  assert.deepEqual(f.writes, [
    ["POST", root, { label: "Research" }, 201],
    ["POST", root + "/new-id/activate", {}, 200]
  ])
  const [, , created] = rows(await harnessAccounts(f))
  assert.equal(created.title, "Research")
  assert.equal(created.value, "Inactive")
  assert.ok(action(created, "Use").confirm)
})

test("both receipt and readback must show the requested activation, rename or deletion", async () => {
  for (const mode of ["wrong receipt", "readback", "wrong rename", "still present", "body"]) {
    const f = fixture()
    const item = rows(await harnessAccounts(f))[1]
    let button = action(item, "Use")
    if (mode === "wrong receipt") f.reply = () => f.rows
    if (mode === "readback")
      f.reply = () => f.rows.map((row) => ({ ...row, isActive: !row.isActive }))
    if (mode === "wrong rename") {
      button = action(await action(item, "Rename…").run(), "Rename")
      f.reply = () => ({ ...f.rows[1], id: "other", label: "Renamed" })
    }
    if (mode === "still present" || mode === "body") {
      button = action(item, "Remove")
      f.reply = () => {
        if (mode === "body") return f.rows.pop()
        return undefined
      }
    }
    await assert.rejects(button.change({ label: "Renamed" }), /confirm/)
    assert.equal(f.writes.length, 1)
  }
})

test("paginated accounts stay within the service limits", async () => {
  const f = fixture()
  f.rows = Array.from({ length: 201 }, (_, i) => account("id-" + i, "Team " + i))
  const first = await harnessAccounts(f)
  assert.equal(rows(first).length, 200)
  const next = await action(first, "More").run()
  assert.equal(rows(next)[0].title, "Team 200")
  assert.equal(rows(await next.back()).length, 200)
})
