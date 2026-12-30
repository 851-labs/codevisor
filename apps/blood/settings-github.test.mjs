import assert from "node:assert/strict"
import test from "node:test"

import { bundled, createdAt, fake } from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"

const catalogId = "dev.codevisor/github"
const path = "plugins/service%2Fa%20%3F%23%25/accounts"
const inventory = new Set(["mcps", "machines", "sync/mcp-overlays"])

function installation(overrides = {}) {
  return {
    id: "145",
    login: "acme",
    kind: "organization",
    repositorySelection: "selected",
    suspended: false,
    ...overrides
  }
}

function account(overrides = {}) {
  return {
    id: "private-account",
    plugin: catalogId,
    identity: "octocat",
    method: "oauth2",
    status: "ok",
    values: {},
    secretsSet: [],
    createdAt,
    ...overrides
  }
}

function fixture(...accounts) {
  const state = fake({ ...bundled(), name: "GitHub", catalogId, args: [catalogId] })
  state.data[path] = { accounts }
  return state
}

function row(page, title) {
  return page.groups.flatMap((group) => group.rows).find((item) => item.title === title)
}

async function accountLink(state) {
  const root = await pluginsPanel(state)
  const details = await row(root, "GitHub").actions[0].run({})
  return row(details, "Accounts")
}

async function view(state) {
  const link = await accountLink(state)
  return link.actions[0].run({})
}

function pluginReads(state) {
  return state.reads.filter((item) => !inventory.has(item))
}

test("read-only and locked GitHub details offer no installation discovery", async () => {
  for (const lock of [
    (state) => {
      state.write = undefined
    },
    (state) => {
      state.data.mcps[0].canEdit = false
    },
    (state) => {
      state.data.mcps[0].command = "other"
    }
  ]) {
    const state = fixture(account())
    lock(state)
    const link = await accountLink(state)
    assert.equal(link.actions, undefined)
    assert.match(link.detail, /unavailable|read-only/i)
    assert.deepEqual(pluginReads(state), [])
    assert.deepEqual(state.writes, [])
  }
})

test("View rechecks the installed plugin before requesting GitHub accounts", async () => {
  const state = fixture(account())
  const link = await accountLink(state)
  state.data.mcps[0].catalogId = "dev.example/other"
  const page = await link.actions[0].run({})
  assert.match(page.note, /Couldn’t load/)
  assert.deepEqual(pluginReads(state), [])
  assert.deepEqual(state.writes, [])
})

test("GitHub accounts keep their own installations, even for a shared organization", async () => {
  const shared = installation({ avatarUrl: "https://private.invalid/avatar" })
  const personal = installation({
    id: "123",
    login: "octocat",
    kind: "user",
    repositorySelection: "all"
  })
  const suspended = installation({ id: "167", login: "inactive", suspended: true })
  const state = fixture(
    account({
      label: "Work",
      githubInstallations: [personal, shared],
      values: { password: "private" },
      secretsSet: ["private"],
      scopes: ["private"],
      accessToken: "private"
    }),
    account({
      id: "foreign",
      plugin: "service/a ?#%",
      identity: "foreign",
      githubInstallations: [personal]
    }),
    account({
      id: "second",
      label: "SAM",
      identity: "sam",
      githubInstallations: [shared, suspended]
    })
  )
  const page = await view(state)
  assert.deepEqual(page.groups, [
    {
      title: "Work (octocat)",
      rows: [
        { title: "octocat", value: "All repositories" },
        { title: "acme", value: "Selected repositories" }
      ]
    },
    {
      title: "SAM",
      rows: [
        { title: "acme", value: "Selected repositories" },
        { title: "inactive", value: "Suspended" }
      ]
    }
  ])
  assert.equal(page.actions, undefined)
  assert.doesNotMatch(JSON.stringify(page), /private|foreign|https|123|145|167|oauth|password/)
  assert.equal((await page.back()).title, "GitHub")
  assert.deepEqual(pluginReads(state), [path])
  assert.deepEqual(state.writes, [])
})

test("missing, empty and reauthorization states are distinct and suppress stale access", async () => {
  const state = fixture(
    account(),
    account({ id: "second", identity: "sam", githubInstallations: [] }),
    account({
      id: "third",
      identity: "jo",
      status: "reauthorize",
      githubInstallations: [installation()]
    })
  )
  assert.deepEqual((await view(state)).groups, [
    { title: "octocat", rows: [{ title: "Repository access unavailable" }] },
    { title: "sam", rows: [{ title: "No GitHub installations" }] },
    { title: "jo", rows: [{ title: "Sign in again" }] }
  ])
  state.data[path].accounts = []
  assert.deepEqual(row(await view(state), "No accounts connected."), {
    title: "No accounts connected."
  })
  assert.deepEqual(state.writes, [])
})

test("unsafe GitHub labels fall back to a public login or the account type", async () => {
  const state = fixture(
    account({ label: "Access token private" }),
    account({ id: "second", label: "x".repeat(64), identity: "ops_private" }),
    account({ id: "third", label: "Studio & Team", identity: "https://private.invalid" })
  )
  const page = await view(state)
  assert.deepEqual(
    page.groups.map((group) => group.title),
    ["octocat", "GitHub account", "Studio & Team"]
  )
})

test("malformed accounts and failed reads never expose partial results or server errors", async () => {
  for (const reply of [
    undefined,
    { accounts: {} },
    { accounts: [null] },
    { accounts: [account(), account()] },
    ...[{ id: ".." }, { createdAt: "invalid" }, { status: "unknown" }, { method: "fields" }].map(
      (invalid) => ({ accounts: [account({ ...invalid, githubInstallations: [installation()] })] })
    )
  ]) {
    const state = fixture()
    if (reply) state.data[path] = reply
    else delete state.data[path]
    const page = await view(state)
    assert.deepEqual(page.groups, [])
    assert.match(page.note, /Couldn’t load/)
    assert.doesNotMatch(JSON.stringify(page), /private|octocat|acme/)
    assert.deepEqual(state.writes, [])
  }
})

test("malformed installation data cannot grant apparent repository access or hide other accounts", async () => {
  for (const invalid of [
    {},
    [null],
    [installation(), installation()],
    ...[
      { id: "" },
      { kind: "team" },
      { login: 1 },
      { login: "https://private.invalid" },
      { login: "ghp_private" },
      { login: "org\u202eprivate" },
      { repositorySelection: "none" },
      { suspended: "false" }
    ].map((fields) => [installation(), installation({ id: "146", ...fields })])
  ]) {
    const state = fixture(
      account({
        label: "Bearer private",
        identity: "github_pat_private",
        githubInstallations: invalid
      }),
      account({
        id: "second",
        label: "https://private.invalid",
        identity: "sam",
        githubInstallations: []
      })
    )
    assert.deepEqual((await view(state)).groups, [
      { title: "GitHub account", rows: [{ title: "Repository access unavailable" }] },
      { title: "sam", rows: [{ title: "No GitHub installations" }] }
    ])
  }
})

test("More and Back retain the account heading without repeating discovery", async () => {
  const githubInstallations = Array.from({ length: 201 }, (_, index) =>
    installation({ id: String(index + 1), login: "org-" + index })
  )
  const state = fixture(account({ githubInstallations }))
  const first = await view(state)
  assert.equal(first.groups[0].rows.length, 200)
  delete state.data[path]
  const more = first.actions.find((action) => action.title === "More")
  const last = await more.run({})
  assert.deepEqual(last.groups, [
    { title: "octocat", rows: [{ title: "org-200", value: "Selected repositories" }] }
  ])
  const back = await last.back()
  assert.deepEqual(back.groups, first.groups)
  assert.equal((await back.back()).title, "GitHub")
  assert.deepEqual(pluginReads(state), [path])
  assert.deepEqual(state.writes, [])
})
