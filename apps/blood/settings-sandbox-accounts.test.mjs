import assert from "node:assert/strict"
import { test } from "node:test"

import { accountId, createdAt, fixture, secret, tart } from "./settings-sandboxes-fixture.mjs"
import { sandboxesPanel } from "./settings-sandboxes.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const accountPath = "sandbox-accounts/account%2Fa%3Fb%23c"
const key = "synthetic-credential"
const endpoint = "https://host.invalid/api"
const defaultUrl = "https://app.daytona.io/api"
const tab = "sandboxes"

function field(id, type, required = true) {
  return { key: id, type, required, label: "Untrusted metadata" }
}

function vendor(id, accountFields = [secret]) {
  return { ...tart, id, displayName: id, accountFields, profileFields: [] }
}

const modal = vendor("modal", [field("tokenId", "string"), field("tokenSecret", "secret")])
const orchard = vendor("tart-orchard", [
  field("controllerUrl", "url"),
  field("serviceAccountName", "string"),
  field("serviceAccountToken", "secret"),
  field("certificateFingerprint", "string", false)
])
const daytona = vendor("daytona", [
  secret,
  { ...field("apiUrl", "url", false), default: defaultUrl },
  field("target", "string", false)
])
const vercel = vendor("vercel", [field("token", "secret"), field("teamId", "choice", false)])

function setup(provider = tart) {
  const fake = fixture(structuredClone(provider))
  const { account, api, replies, writes, events } = fake
  account.secretsSet = provider.accountFields.filter((f) => f.type === "secret").map((f) => f.key)
  replies["sandbox-profiles"].profiles = []
  replies.info = { ...api.info }
  api.secureFields = true
  api.write = async (method, path, body, status) => {
    events.push(method)
    writes.push({ method, path, body, status })
    if (method === "DELETE") replies["sandbox-accounts"].accounts = []
    return { identity: key, values: { apiKey: key } }
  }
  return fake
}

function first(page, group) {
  return page.groups.find((item) => item.title === group).rows[0]
}

function action(page, title) {
  const found = page.actions.find((item) => item.title === title)
  assert.ok(found, "Missing " + title)
  return found
}

async function add(api) {
  return action(first(await sandboxesPanel(api), "Providers"), "Add Account").run()
}

async function edit(api) {
  return action(first(await sandboxesPanel(api), "Accounts"), "Edit Account").run()
}

async function details(api) {
  return action(first(await sandboxesPanel(api), "Accounts"), "View").run()
}

function secure(form, id, required) {
  const input = form.fields.find((item) => item.key === id)
  assert.equal(input.secret, true)
  assert.equal(input.value, "")
  assert.equal(input.required, required)
}

test("read-only pages expose no account commands, inputs or saved credentials", async () => {
  const { api, account, writes } = setup(modal)
  account.values = { tokenId: "sample-id" }
  account.identity = "sample-identity"
  delete account.label
  delete api.write
  const root = await sandboxesPanel(api)
  const provider = await action(first(root, "Providers"), "View").run()
  const view = await details(api)
  assert.deepEqual(view.actions, [])
  assert.deepEqual(provider.actions, [])
  assert.doesNotMatch(
    JSON.stringify([root, provider, view]),
    /sample-|Add Account|Edit Account|Delete Account|fields|destructive/
  )
  assert.deepEqual(writes, [])
})

test("credential forms stay unavailable until the host explicitly supports secure fields", async () => {
  for (const secureFields of [undefined, false, "true"]) {
    const { api } = setup(vendor("runpod"))
    api.secureFields = secureFields
    const root = await sandboxesPanel(api)
    const provider = await action(first(root, "Providers"), "View").run()
    assert.doesNotMatch(
      JSON.stringify([root, provider, await details(api)]),
      /Add Account|Edit Account/
    )
  }
})

test("machine accounts bind to the advertised local host and ignore submitted routing keys", async () => {
  for (const id of ["tart", "apple-container"]) {
    const provider = vendor(id, [{ ...tart.accountFields[0], capability: id }])
    const { api, replies, writes, events } = setup(provider)
    replies["sandbox-providers"].capabilities = [id]
    replies["sandbox-accounts"].accounts = []
    delete api.secureFields
    const root = await sandboxesPanel(api)
    const view = await action(first(root, "Providers"), "View").run()
    const form = await action(view, "Add Account").run()
    assert.equal(form.back(), view)
    assert.match(JSON.stringify(form), /Mac Studio/)
    assert.doesNotMatch(JSON.stringify(form), /mac-local/)
    assert.deepEqual(
      form.fields.map((input) => input.key),
      ["label"]
    )
    const save = action(form, "Add Account")
    const result = await save.change({ label: "  Lab ", machineId: "remote", provider: "other" })
    assert.deepEqual(writes, [
      {
        method: "POST",
        path: "sandbox-accounts",
        status: 201,
        body: { provider: id, label: "Lab", values: { machineId: "mac-local" } }
      }
    ])
    assert.equal(result.title, "Sandboxes")
    assert.deepEqual(events.slice(events.indexOf("POST"), events.indexOf("POST") + 3), [
      "POST",
      "refresh",
      "sandbox-providers"
    ])
    await assert.rejects(save.change({}), /Refresh/)
    assert.equal(writes.length, 1)
  }
})

test("API key setup requires a password input and never echoes values or verification failures", async () => {
  for (const id of ["e2b", "instabox", "runpod"]) {
    const { api, writes } = setup(vendor(id, [{ ...secret, help: key, placeholder: key }]))
    const form = await add(api)
    secure(form, "apiKey", true)
    const save = action(form, "Add Account")
    assert.match(save.confirm, /Cloud/)
    for (const apiKey of [undefined, "", "   ", 42, "bad\ninput", "界".repeat(1400)])
      await assert.rejects(save.change({ apiKey }), /required|one line/)
    await assert.rejects(save.change({ apiKey: key, label: "sk-fake" }), /label/)
    assert.deepEqual(writes, [])
    const root = await save.change({ apiKey: " " + key + " ", label: " ", ignored: "x" })
    assert.deepEqual(writes[0].body, { provider: id, values: { apiKey: key } })
    assert.doesNotMatch(JSON.stringify([form, root]), /synthetic-credential/)
  }
  const { api, events } = setup(vendor("e2b"))
  api.write = async () => {
    throw new Error(key)
  }
  const save = action(await add(api), "Add Account")
  await assert.rejects(save.change({ apiKey: key }), {
    message: "Couldn’t change the sandbox account. Refresh and check your settings."
  })
  assert.ok(!events.includes("refresh"))
})

test("edits send only replacement secrets and retain the undisplayed Modal ID", async () => {
  const { api, account, writes } = setup(modal)
  account.values = { tokenId: "masked-id" }
  account.identity = "masked-identity"
  const form = await edit(api)
  secure(form, "tokenId", false)
  secure(form, "tokenSecret", false)
  assert.doesNotMatch(
    JSON.stringify([form, form.back(), await details(api)]),
    /masked-|Untrusted metadata/
  )
  const save = action(form, "Save Changes")
  await assert.rejects(save.change({ tokenId: "new-id" }), /new token/)
  const root = await save.change({
    id: "other",
    label: " Work Two ",
    tokenSecret: " ",
    tokenId: ""
  })
  assert.deepEqual(writes, [
    {
      method: "PUT",
      path: accountPath,
      status: 200,
      body: { provider: "modal", label: "Work Two", values: { tokenId: "masked-id" } }
    }
  ])
  const again = action(first(root, "Accounts"), "Edit Account").run()
  const updated = await action(again, "Save Changes").change({
    label: "",
    tokenId: "new-id",
    tokenSecret: key
  })
  assert.deepEqual(writes[1].body, {
    provider: "modal",
    values: { tokenId: "new-id", tokenSecret: key }
  })
  assert.doesNotMatch(JSON.stringify(updated), /synthetic-credential|masked-/)
})

test("an absent secretsSet entry cannot authorize an empty credential", async () => {
  const { api, account, writes } = setup(vendor("runpod"))
  account.secretsSet = []
  const form = await edit(api)
  secure(form, "apiKey", true)
  await assert.rejects(action(form, "Save Changes").change({ label: "New" }), /required/)
  assert.deepEqual(writes, [])
})

test("Daytona keeps custom endpoints private, validates HTTPS and binds saved keys to the endpoint", async () => {
  const { api, account, writes } = setup(daytona)
  account.values = { apiUrl: endpoint, target: "us" }
  const form = await edit(api)
  secure(form, "apiUrl", false)
  secure(form, "apiKey", false)
  assert.equal(form.fields.find((item) => item.key === "target").value, "us")
  assert.doesNotMatch(JSON.stringify(form), /host\.invalid/)
  const save = action(form, "Save Changes")
  for (const apiUrl of [
    "http://host.invalid",
    "https://a:b@host.invalid",
    endpoint + "?a=b",
    endpoint + "#key"
  ])
    await assert.rejects(save.change({ apiUrl, apiKey: key }), /format/)
  await assert.rejects(save.change({ apiUrl: defaultUrl }), /new API key/)
  await assert.rejects(save.change({ apiKey: key }), /URL/)
  await assert.rejects(save.change({ target: "https://bad.invalid" }), /format/)
  await save.change({ apiUrl: "", target: "eu", apiKey: "" })
  assert.deepEqual(
    writes.map((write) => write.body.values),
    [{ apiUrl: endpoint, target: "eu" }]
  )
  await action(await add(api), "Add Account").change({ apiKey: key })
  assert.deepEqual(writes[1].body.values, { apiKey: key, apiUrl: defaultUrl })
})

test("Orchard preserves masked settings and requires fresh credentials when trust changes", async () => {
  const { api, account, writes } = setup(orchard)
  const saved = {
    controllerUrl: endpoint,
    serviceAccountName: "masked-name",
    certificateFingerprint: "ab".repeat(32)
  }
  account.values = saved
  const create = await add(api)
  for (const input of orchard.accountFields) secure(create, input.key, input.required)
  const form = await edit(api)
  assert.doesNotMatch(JSON.stringify(form), /host\.invalid|masked-name|abababab/)
  const save = action(form, "Save Changes")
  for (const change of [
    { controllerUrl: "https://other.invalid" },
    { serviceAccountName: "new" },
    { certificateFingerprint: "bc".repeat(32) }
  ])
    await assert.rejects(save.change(change), /new token/)
  await assert.rejects(save.change({ serviceAccountToken: key }), /URL/)
  await save.change({ label: "Studio", serviceAccountToken: "" })
  assert.deepEqual(
    writes.map((write) => write.body.values),
    [saved]
  )
})

test("Vercel accepts a team ID and preserves its selection without copying resolved project data", async () => {
  const { api, account, writes } = setup(vercel)
  account.values = { teamId: "team-sample", projectId: "project-sample" }
  const form = await add(api)
  secure(form, "token", true)
  secure(form, "teamId", false)
  await action(form, "Add Account").change({ token: key, teamId: "team-2" })
  const editing = await edit(api)
  assert.doesNotMatch(JSON.stringify(editing), /team-sample|project-sample/)
  await action(editing, "Save Changes").change({})
  assert.deepEqual(
    writes.map((write) => write.body.values),
    [{ token: key, teamId: "team-2" }, { teamId: "team-sample" }]
  )
})

test("the settings service requires confirmation for the exact non-cascading DELETE", async () => {
  const { api, writes } = setup()
  const service = settingsService({ sandboxes: sandboxesPanel }, api)
  const root = await load(service, { ...open, tab })
  const row = first(root, "Accounts")
  const page = await load(service, click(root, action(row, "View").id))
  const remove = action(page, "Delete Account")
  assert.equal(remove.destructive, true)
  assert.match(remove.confirm, /Mac Studio · Work/)
  assert.doesNotMatch(remove.confirm, /account\/a/)
  const unconfirmed = click(page, remove.id)
  assert.deepEqual(service(line(unconfirmed)), rejected)
  assert.deepEqual(writes, [])
  const confirmed = { ...unconfirmed, confirmed: true }
  const result = await load(service, confirmed)
  assert.equal(first(result, "Accounts").title, "No accounts yet.")
  assert.deepEqual(service(line(confirmed)), rejected)
  assert.deepEqual(writes, [{ method: "DELETE", path: accountPath, body: undefined, status: 204 }])
})

const sandbox = {
  id: "vm",
  state: "ready",
  accountId,
  provider: "tart",
  name: "Test",
  projectId: "a",
  createdAt
}
const unsafeRemoval = [
  ({ replies, profile }) => replies["sandbox-profiles"].profiles.push(profile),
  ({ replies, profile }) =>
    replies["sandbox-profiles"].profiles.push({ ...profile, provider: "other" }),
  ({ replies }) => replies.sandboxes.push(sandbox),
  ({ replies }) => replies.sandboxes.push({ ...sandbox, accountId: undefined }),
  ({ replies }) => replies.sandboxes.push({ ...sandbox, accountId: "missing", profileId: "lost" }),
  ({ replies }) => {
    replies.sandboxes = {}
  },
  ({ replies }) => {
    delete replies.sandboxes
  },
  ({ replies }) => {
    delete replies.machines
  },
  ({ replies }) => replies.machines.machines.push({ id: "away", isCurrent: false, online: false })
]

test("account removal stays unavailable when usage is known or cannot be verified", async () => {
  const cloud = setup(vendor("instabox"))
  assert.ok(!(await details(cloud.api)).actions.some((item) => item.destructive))
  for (const mutate of unsafeRemoval) {
    const fake = setup()
    mutate(fake)
    const page = await details(fake.api)
    assert.ok(!page.actions.some((item) => item.destructive))
    assert.match(page.groups[0].note, /verify|profiles/)
    assert.deepEqual(fake.writes, [])
  }
})

test("dependency changes and failed reads invalidate an open removal confirmation", async () => {
  for (const mutate of unsafeRemoval) {
    const fake = setup()
    const remove = action(await details(fake.api), "Delete Account")
    mutate(fake)
    await assert.rejects(remove.change({ id: "other", cascade: true }), /verified/)
    assert.deepEqual(fake.writes, [])
    assert.ok(!fake.events.includes("refresh"))
  }
})

test("schema drift, unexpected account data and unsupported machines cannot open unsafe editors", async () => {
  const cases = [
    ({ replies }) => {
      replies["sandbox-providers"].providers[0].accountFields[0].type = "string"
    },
    ({ replies }) => {
      replies["sandbox-providers"].providers[0].accountFields.push(secret)
    },
    ({ replies }) => {
      replies["sandbox-providers"].providers[0].accountFields[0].default = key
    },
    ({ account }) => {
      account.values = { apiKey: key }
    },
    ({ account }) => {
      account.values = { unknown: key }
    },
    ({ account }) => {
      delete account.secretsSet
    },
    ({ account }) => {
      account.secretsSet = [key]
    }
  ]
  for (const mutate of cases) {
    const fake = setup(vendor("e2b"))
    mutate(fake)
    const page = await details(fake.api)
    assert.doesNotMatch(JSON.stringify(page), /Edit Account|synthetic-credential/)
  }
  const { api, replies } = setup()
  replies["sandbox-providers"].capabilities = []
  assert.doesNotMatch(JSON.stringify(await sandboxesPanel(api)), /Edit Account|Add Account/)
})

test("rechecks stop stale account writes before contacting the provider", async () => {
  const cases = [
    ({ account }) => {
      account.label = "Renamed"
    },
    ({ account }) => {
      account.createdAt = "2026-11-03T00:00:00.000Z"
    },
    ({ account, replies }) => replies["sandbox-accounts"].accounts.push(account),
    ({ replies }) => {
      delete replies["sandbox-accounts"]
    },
    ({ replies }) => {
      delete replies["sandbox-profiles"]
    },
    ({ replies }) => {
      replies["sandbox-providers"].providers[0].tested = false
    },
    ({ replies }) => {
      replies["sandbox-providers"].capabilities = []
    },
    ({ replies }) => {
      replies.info.cloudDeviceId = "another"
    },
    ({ api }) => {
      api.info.machineId = "another"
    }
  ]
  for (const mutate of cases) {
    const fake = setup()
    const save = action(await edit(fake.api), "Save Changes")
    mutate(fake)
    await assert.rejects(save.change({ label: "Lab" }), /verified/)
    assert.deepEqual(fake.writes, [])
  }
})

test("deletion distinguishes equal account titles and leaves unrelated dependencies alone", async () => {
  const { api, replies, account, profile, writes } = setup()
  replies["sandbox-accounts"].accounts.push({ ...account, id: "second" })
  replies["sandbox-profiles"].profiles.push(profile)
  replies.sandboxes.push({ ...sandbox, profileId: profile.id })
  const root = await sandboxesPanel(api)
  const rows = root.groups.find((group) => group.title === "Accounts").rows
  const page = await action(rows[1], "View").run()
  const remove = action(page, "Delete Account")
  assert.match(remove.confirm, /Account 2/)
  await remove.change({ id: accountId, cascade: true })
  assert.deepEqual(writes, [
    { method: "DELETE", path: "sandbox-accounts/second", body: undefined, status: 204 }
  ])
})

test("an account change locks competing profile changes from the same page", async () => {
  const { api, writes } = setup()
  const page = await details(api)
  const form = action(page, "Edit Account").run()
  const profile = await action(page, "Add Profile").run()
  const saving = action(form, "Save Changes").change({ label: "New" })
  await assert.rejects(action(profile, "Add Profile").change({}), /Refresh/)
  await saving
  assert.deepEqual(
    writes.map((write) => write.path),
    [accountPath]
  )
})
