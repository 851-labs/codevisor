import assert from "node:assert/strict"
import { test } from "node:test"

import {
  accountId,
  createdAt,
  fixture,
  image,
  limitsPath,
  pause,
  profileId,
  secret,
  tart
} from "./settings-sandboxes-fixture.mjs"
import { sandboxesPanel } from "./settings-sandboxes.mjs"

const profilePath = "sandbox-profiles/profile%2F1%3F%23"

function rows(page, title) {
  if (!title) return page.groups.flatMap((group) => group.rows)
  const match = page.groups.find((group) => group.title === title)
  assert.ok(match, "Missing group " + title)
  return match.rows
}

function row(page, title) {
  const match = rows(page).find((item) => item.title === title)
  assert.ok(match, "Missing row " + title)
  return match
}

function action(source, title) {
  const match = source.actions?.find((item) => item.title === title)
  assert.ok(match, "Missing action " + title)
  assert.notEqual(typeof match.run === "function", typeof match.change === "function")
  return match
}

function open(source, title, values = {}) {
  return action(source, title).run(values)
}

async function edit(api) {
  return open(row(await sandboxesPanel(api), "Build"), "Open")
}

async function create(api) {
  return open(rows(await sandboxesPanel(api), "Accounts")[0], "Add Profile")
}

test("read-only browsing links accounts to local and remote hosts and reports actual availability", async () => {
  const { api, replies, profile, account } = fixture()
  replies.machines.machines.push({ id: "remote", name: "Laptop", online: false, isCurrent: false })
  replies["sandbox-accounts"].accounts.push({
    ...account,
    id: "away",
    label: "Travel",
    values: { machineId: "remote" }
  })
  replies["sandbox-profiles"].profiles.push(
    { ...profile, name: "Away", id: "off", accountId: "away" },
    { ...profile, name: "Old", id: "lost", accountId: "missing" }
  )
  replies["sandbox-profiles/availability"].profiles = [
    { profileId: "off", disabledReason: "Runs on another Mac" },
    { profileId, full: true, disabledReason: "This Mac already runs 2 macOS VMs" }
  ]
  replies.sandboxes.push({
    id: "vm",
    name: "Research",
    projectId: "project",
    state: "ready",
    provider: "tart",
    createdAt,
    backupError: "private transport failure"
  })
  const page = await sandboxesPanel({ ...api, write: undefined })
  assert.equal(row(page, "Build").value, "Full")
  assert.match(row(page, "Build").detail, /2 macOS VMs/)
  assert.equal(row(page, "Away").value, "Unavailable")
  assert.equal(row(page, "Laptop").value, "Offline")
  assert.equal(rows(page, "Other Profiles")[0].value, "Unknown")
  assert.match(row(page, "Research").detail, /backup failed/)
  assert.doesNotMatch(JSON.stringify(page), /private|mac-local|profile\/1|account\/a/)

  const host = await open(row(page, "Mac Studio"), "View")
  assert.match(row(host, "Memory").detail, /20 GB/)
  const vendor = await open(row(page, "Tart"), "View")
  assert.equal(rows(vendor, "Accounts").length, 2)
  const provider = await open(row(vendor, "Tart · Laptop · Travel"), "View")
  assert.deepEqual(
    rows(provider, "Profiles").map((item) => item.title),
    ["Away"]
  )
  assert.doesNotMatch(row(provider, "Memory").detail, /20 GB/)
  const detail = await open(row(provider, "Away"), "Open")
  assert.equal(row(detail, "CPUs").value, "4")
  assert.equal(detail.fields, undefined)
  assert.deepEqual(detail.actions, [])
  assert.equal((await detail.back()).title, provider.title)
  assert.doesNotMatch(JSON.stringify([vendor, provider, detail]), /Add Profile|ghcr|Delete Profile/)
})

test("a local draft uses host and account limits and posts only selected typed options", async () => {
  const { api, writes, reads, replies, events } = fixture()
  replies[limitsPath].maximums.cpu = 4
  const form = await create(api)
  assert.ok(reads.includes(limitsPath))
  assert.equal(form.fields[0].value, "Tart VM")
  const cpus = await open(row(form, "CPUs"), "Choose", { name: "  Video  " })
  assert.deepEqual(
    rows(cpus).map((item) => item.title),
    ["2", "3", "4"]
  )
  const changed = await open(row(cpus, "3"), "Select", { cpu: "18" })
  const memory = await open(row(changed, "Memory"), "Choose")
  assert.equal(rows(memory).at(-1).title, "20 GB")
  assert.equal((await memory.back()).fields[0].value, "Video")
  const ready = await open(row(memory, "20 GB"), "Select")
  assert.deepEqual(writes, [])
  const page = await action(ready, "Add Profile").change({
    accountId: "wrong",
    provider: "wrong",
    cpu: "6",
    image: "wrong"
  })
  assert.deepEqual(writes, [
    {
      method: "POST",
      path: "sandbox-profiles",
      status: 201,
      body: { name: "Video", provider: "tart", accountId, values: { cpu: 3, memoryGiB: 20, image } }
    }
  ])
  assert.equal(row(page, "Video").value, "Unknown")
  assert.deepEqual(events.slice(events.indexOf("POST"), events.indexOf("POST") + 3), [
    "POST",
    "refresh",
    "sandbox-providers"
  ])
  await assert.rejects(action(ready, "Add Profile").change({}), /Refresh/)
  assert.equal(writes.length, 1)
})

test("platform changes drop inactive fields and respect account size and idle choices on PUT", async () => {
  const sizes = [
    { value: "4", label: "4 CPUs, 8 GB" },
    { value: "8", label: "8 CPUs, 16 GB" },
    { value: "16", label: "16 CPUs, 32 GB" }
  ]
  const size = {
    key: "vcpus",
    label: "Size",
    required: false,
    type: "choice",
    default: "4",
    visibleWhen: { key: "platform", value: "linux" },
    choices: sizes,
    replacedBy: "snapshot"
  }
  const provider = {
    id: "instabox",
    displayName: "InstaBox",
    sandboxNoun: "InstaBox sandbox",
    platform: "linux",
    tested: true,
    accountFields: [secret],
    profileFields: [
      {
        type: "choice",
        key: "platform",
        label: "Operating system",
        required: false,
        default: "linux",
        choices: [
          { value: "linux", label: "Linux" },
          { value: "win32", label: "Windows" }
        ]
      },
      size,
      { ...size, key: "windowsVcpus", visibleWhen: { key: "platform", value: "win32" } },
      pause
    ]
  }
  const { api, replies, writes } = fixture(provider, {
    platform: "linux",
    vcpus: "16",
    pauseAfter: "30"
  })
  replies[limitsPath] = {
    maximums: { windowsVcpus: 8 },
    choices: { pauseAfter: [pause.choices[0]] }
  }
  const form = await edit(api)
  const os = await open(row(form, "Operating system"), "Choose")
  const windows = await open(row(os, "Windows"), "Select")
  const menu = await open(row(windows, "Size"), "Choose")
  assert.deepEqual(
    rows(menu).map((item) => item.title),
    ["4 CPUs, 8 GB", "8 CPUs, 16 GB"]
  )
  const ready = await open(row(menu, "8 CPUs, 16 GB"), "Select")
  const idle = await open(row(ready, "Pause when idle"), "Choose")
  assert.deepEqual(
    rows(idle).map((item) => item.title),
    ["After 30 min"]
  )
  const page = await action(ready, "Save Changes").change({
    name: " Windows QA ",
    platform: "linux"
  })
  assert.deepEqual(writes, [
    {
      method: "PUT",
      path: profilePath,
      status: 200,
      body: {
        name: "Windows QA",
        accountId,
        provider: "instabox",
        values: { platform: "win32", windowsVcpus: "8", pauseAfter: "30" }
      }
    }
  ])
  assert.equal(row(page, "Windows QA").value, "Available")
})

test("dynamic GPU choices paginate privately and recalculate cost after selection", async () => {
  const provider = {
    id: "runpod",
    displayName: "Runpod",
    sandboxNoun: "Runpod sandbox",
    tested: true,
    platform: "linux",
    accountFields: [secret],
    profileFields: [
      { key: "gpu", label: "GPU model", type: "string", required: true, default: "internal-0" },
      {
        key: "gpuCount",
        label: "GPU count",
        type: "number",
        required: false,
        default: 1,
        min: 1,
        max: 8,
        steps: [1, 2, 3, 4, 5, 6, 7, 8]
      }
    ]
  }
  const { api, replies, writes } = fixture(provider, { gpu: "internal-0", gpuCount: 2 })
  const gpu = Array.from({ length: 201 }, (_, index) => ({
    value: "internal-" + index,
    label: "Model " + index,
    hourlyRateUSD: index / 100
  }))
  replies[limitsPath].choices = { gpu }
  const first = await open(row(await edit(api), "GPU model"), "Choose")
  assert.equal(rows(first).length, 200)
  const more = await open(first, "More")
  assert.equal(rows(await more.back()).length, 200)
  assert.equal(row(more, "Model 200").detail, "$2.00/hr")
  assert.doesNotMatch(JSON.stringify([first, more]), /internal-/)
  const ready = await open(row(more, "Model 200"), "Select")
  assert.equal(row(ready, "GPU cost while running").value, "$4.00/hr")
  await action(ready, "Save Changes").change({})
  assert.deepEqual(writes[0].body.values, { gpu: "internal-200", gpuCount: 2 })
})

test("free numeric inputs are validated and survive local advanced field edits", async () => {
  const provider = {
    id: "e2b",
    displayName: "E2B",
    sandboxNoun: "E2B sandbox",
    platform: "linux",
    tested: true,
    accountFields: [secret],
    profileFields: [
      {
        type: "string",
        key: "template",
        label: "Template",
        required: false,
        default: "base",
        section: "advanced"
      },
      { type: "number", key: "cpu", label: "CPUs", required: false, default: 2, min: 1, max: 8 },
      pause
    ]
  }
  const { api, writes } = fixture(provider, { template: "base", cpu: 2, pauseAfter: "30" })
  const form = await edit(api)
  const save = action(form, "Save Changes")
  for (const values of [{ name: "  " }, { name: "界".repeat(1400) }, { cpu: "9" }, { cpu: "NaN" }])
    await assert.rejects(save.change(values), /Enter|Check/)
  const template = await open(row(form, "Template"), "Edit", { cpu: "5", name: "Custom" })
  assert.throws(
    () => open(template, "Use Name", { reference: "https://example.invalid" }),
    /short name/
  )
  const ready = await open(template, "Use Name", { reference: "tools" })
  assert.deepEqual(writes, [])
  await action(ready, "Save Changes").change({})
  assert.deepEqual(writes[0].body, {
    name: "Custom",
    provider: "e2b",
    accountId,
    values: { cpu: 5, template: "tools", pauseAfter: "30" }
  })
})

test("Daytona snapshots hide replaced settings but preserve their values like the Swift draft", async () => {
  const linux = { key: "platform", value: "linux" }
  const provider = {
    id: "daytona",
    displayName: "Daytona",
    sandboxNoun: "Daytona sandbox",
    platform: "linux",
    tested: true,
    accountFields: [secret],
    profileFields: [
      {
        key: "platform",
        label: "Operating system",
        type: "choice",
        required: false,
        default: "linux",
        choices: [{ value: "linux", label: "Linux" }]
      },
      {
        key: "image",
        label: "Image",
        type: "string",
        required: false,
        visibleWhen: linux,
        section: "advanced",
        replacedBy: "snapshot",
        default: "debian:bookworm-slim"
      },
      {
        key: "snapshot",
        label: "Snapshot",
        type: "string",
        required: false,
        visibleWhen: linux,
        section: "advanced"
      },
      {
        key: "cpu",
        label: "CPUs",
        type: "number",
        required: false,
        default: 2,
        min: 1,
        visibleWhen: linux,
        steps: [1, 2, 3, 4],
        fallbackMax: 4,
        replacedBy: "snapshot"
      }
    ]
  }
  const { api, writes } = fixture(provider, { platform: "linux", cpu: 3, image: "ubuntu:24.04" })
  const form = await edit(api)
  assert.equal(row(form, "Image").value, "ubuntu:24.04")
  const ref = await open(row(form, "Snapshot"), "Edit")
  const ready = await open(ref, "Use Name", { reference: "tools" })
  assert.ok(!rows(ready).some((item) => ["CPUs", "Image"].includes(item.title)))
  await action(ready, "Save Changes").change({})
  assert.deepEqual(writes[0].body.values, {
    platform: "linux",
    cpu: 3,
    image: "ubuntu:24.04",
    snapshot: "tools"
  })
})

test("delete confirms the original name and removes only the selected encoded profile", async () => {
  const { api, writes } = fixture()
  const remove = action(await edit(api), "Delete Profile")
  assert.equal(remove.destructive, true)
  assert.match(remove.confirm, /Build/)
  assert.deepEqual(writes, [])
  const page = await remove.change({ name: "Different", id: "other" })
  assert.deepEqual(writes, [{ method: "DELETE", path: profilePath, body: undefined, status: 204 }])
  assert.equal(rows(page, "Profiles")[0].title, "No profiles yet")
})

test("writes stop on changed identities, content, options, duplicate IDs or read failure", async () => {
  const cases = [
    [
      "Delete Profile",
      ({ profile }) => {
        profile.createdAt = "2026-11-12T00:00:00.000Z"
      }
    ],
    [
      "Delete Profile",
      ({ api }) => {
        api.info.id = "elsewhere"
      }
    ],
    [
      "Delete Profile",
      ({ profile, replies }) => replies["sandbox-profiles"].profiles.push(profile)
    ],
    [
      "Delete Profile",
      ({ replies }) => {
        delete replies["sandbox-profiles"]
      }
    ],
    [
      "Save Changes",
      ({ profile }) => {
        profile.values.cpu = 5
      }
    ],
    [
      "Save Changes",
      ({ replies }) => {
        replies[limitsPath].maximums.cpu = 3
      }
    ],
    [
      "Add Profile",
      ({ account }) => {
        account.values.machineId = "another"
      }
    ]
  ]
  for (const [title, mutate] of cases) {
    const fake = fixture()
    const openPage = title === "Add Profile" ? create : edit
    const page = await openPage(fake.api)
    mutate(fake)
    await assert.rejects(action(page, title).change({}), /couldn’t be verified/)
    assert.deepEqual(fake.writes, [])
    assert.ok(!fake.events.includes("refresh"))
  }
})

test("hidden fields cannot leak or be silently discarded by a replacement update", async () => {
  const orchard = {
    ...tart,
    id: "tart-orchard",
    displayName: "Tart Orchard",
    accountFields: [
      { type: "url", key: "controllerUrl", label: "Controller URL", required: true },
      { type: "secret", key: "serviceAccountToken", label: "Service account token", required: true }
    ],
    profileFields: [
      { key: "username", label: "Username", type: "string", required: false, section: "advanced" },
      { key: "password", label: "Password", type: "string", required: false, section: "advanced" }
    ]
  }
  const { api, replies, account } = fixture(orchard, { username: "hidden", password: "hidden" })
  account.values = { controllerUrl: "https://example.invalid" }
  replies["sandbox-profiles/availability"].profiles[0].disabledReason = "See /private/hidden"
  const page = await sandboxesPanel(api)
  const detail = await open(row(page, "Build"), "Open")
  assert.doesNotMatch(
    JSON.stringify([page, detail]),
    /hidden|example\.invalid|password|username|Save Changes/i
  )
  assert.match(detail.note, /macOS/)
})

test("partial reads remain browsable and transport errors stay private", async () => {
  const { api, replies, events } = fixture()
  delete replies["sandbox-profiles/availability"]
  delete replies[limitsPath]
  api.write = async () => {
    throw new Error("private transport failure")
  }
  const page = await sandboxesPanel(api)
  assert.equal(row(page, "Build").value, "Unknown")
  const form = await open(row(page, "Build"), "Open")
  assert.match(form.note, /limits/)
  await assert.rejects(action(form, "Save Changes").change({ name: "New" }), {
    message: "Couldn’t change the sandbox profile. Refresh and check your settings."
  })
  assert.ok(!events.includes("refresh"))
  delete replies["sandbox-accounts"]
  const partial = await open(page, "Refresh")
  assert.match(rows(partial, "Accounts")[0].title, /refreshing/)
  assert.deepEqual((await open(row(partial, "Build"), "Open")).actions, [])
})
