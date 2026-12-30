import assert from "node:assert/strict"

import { harnessAccounts } from "./settings-harness-accounts.mjs"

export function accountFixture(id = "codex", title = "Codex") {
  const info = { id: "sample-server", kind: "local", machineId: "this-mac", version: "1" }
  const base = "harnesses/" + id + "/accounts"
  const row = {
    id: "local-account",
    label: "Personal",
    harnessId: id,
    profileKind: "managed",
    authState: "unauthenticated",
    isActive: true,
    canLogin: true,
    canLogout: false
  }
  const fixture = {
    id,
    title,
    info,
    authAvailable: true,
    secureFields: true,
    current: { ...info },
    harness: {
      id,
      name: title,
      source: "registry",
      launchKind: "executable",
      readiness: { state: "ready", path: "/synthetic/bin" },
      enabled: false,
      desiredEnabled: true
    },
    multiple: true,
    methods: [
      method("chatgpt", "browser"),
      method("chatgptDeviceCode", "deviceCode"),
      method("apiKey", "apiKey")
    ],
    row,
    rows: [row],
    writes: [],
    refreshes: 0,
    async get(path) {
      if (path === "info") return structuredClone(fixture.current)
      if (path === base) return structuredClone(fixture.rows)
      assert.equal(path, "harnesses?include=lifecycle")
      const auth = {
        state: row.authState,
        accounts: fixture.rows,
        loginMethods: fixture.methods,
        supportsMultipleAccounts: fixture.multiple
      }
      return structuredClone([{ auth, ...fixture.harness }, ...(fixture.others ?? [])])
    },
    async write(verb, path, body, status) {
      fixture.writes.push([verb, path, body, status])
      return structuredClone(await fixture.reply())
    },
    refresh() {
      fixture.refreshes++
    },
    back: () => ({ title }),
    open: () => harnessAccounts(fixture),
    async choices() {
      const page = await fixture.open()
      return action(rows(page)[0], "Sign In…").run()
    },
    signedIn() {
      return Object.assign(row, { authState: "authenticated", canLogout: true })
    }
  }
  return fixture
}

export function method(id, kind) {
  return { id, kind, name: "Example method" }
}

export function action(page, title) {
  const match = page.actions.find((button) => button.title === title)
  assert.ok(match, "Missing " + title)
  return match
}

export function change(page, title) {
  const button = action(page, title)
  assert.equal(typeof button.confirm, "string")
  assert.ok(button.confirm.trim())
  assert.equal(button.run, undefined)
  return button.change
}

export function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

export function ended(page) {
  for (const key of ["authPending", "authUrl", "observe"])
    assert.equal(Object.hasOwn(page, key), false)
  assert.equal(page.fields, undefined)
  assert.doesNotMatch(
    JSON.stringify(page),
    /flow-sample|private|https:|local-account|WXYZ|sample-input/i
  )
}
