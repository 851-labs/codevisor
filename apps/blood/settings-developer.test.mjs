import assert from "node:assert/strict"
import { test } from "node:test"

import { developerPanel } from "./settings-developer.mjs"
import { click, expectFailure, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const now = 1700000000000
const start = { ...open, tab: "developer" }
const channel = "Update channel"
const mode = "Developer Mode"
const settings = "sync/settings"
const flags = "feature-flags"

function entry(key, value, wallMs = now - 1, counter = 0) {
  return { key, value, timestamp: { wallMs, counter, deviceId: "private-device" } }
}

function flag(id, enabled) {
  return { id, enabled, title: "private-title", description: "private-description" }
}

function fixture(t, entries = []) {
  t.mock.timers.enable({ apis: ["Date"], now })
  const data = {
    info: {
      kind: "local",
      id: "private-server",
      machineId: "private-machine",
      cloudDeviceId: "private-cloud",
      version: "dev"
    },
    [flags]: {
      flags: [
        flag("developerMode", false),
        flag("private-future", true),
        flag("feed", true),
        flag("voice", true),
        flag("connectedAgents", false),
        flag("sentryIntegrationPlugin", true),
        flag("iosDistribution", false)
      ]
    },
    [settings]: { namespace: "settings", entries }
  }
  const reads = []
  const writes = []
  const context = {
    info: { ...data.info },
    async get(path) {
      reads.push(path)
      if (!Object.hasOwn(data, path) || data[path] instanceof Error) throw new Error("private-read")
      return structuredClone(data[path])
    },
    async write(method, path, body, status) {
      writes.push(structuredClone({ method, path, body, status }))
      if (path === settings) {
        const [change] = body.entries
        const keep = data[settings].entries.filter((item) => item.key !== change.key)
        data[settings].entries = [...keep, { ...structuredClone(change), deleted: false }]
        return structuredClone(data[settings])
      }
      const target = data[flags].flags.find((item) => path === flags + "/" + item.id)
      if (!target) throw new Error("private-write")
      target.enabled = body.enabled
      return structuredClone(target)
    },
    refresh() {
      reads.push("harness discovery")
    }
  }
  return { context, data, reads, writes }
}

function reader(context) {
  return settingsService({ developer: developerPanel }, context)
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function row(page, title) {
  const match = rows(page).find((item) => item.title === title)
  assert.ok(match, title)
  return match
}

function action(page, title, label) {
  const items = row(page, title).actions
  const button = items.find((item) => !label || item.title === label)
  assert.ok(button, label ?? title)
  return button
}

function confirm(page, button) {
  return click(page, button.id, { confirmed: true })
}

function checkDisclosure(page, button) {
  assert.equal(button.writing, true)
  assert.match(button.confirm, /sync.*other Codevisor apps and machines/)
  assert.doesNotMatch(JSON.stringify(page), /private-/)
}

test("read-only shows synced choices, refreshes changes and never exposes write commands", async (t) => {
  const { context, data, reads, writes } = fixture(t, [
    entry("updateChannel", "alpha"),
    entry("private-unrelated", "private-value")
  ])
  delete context.write
  const service = reader(context)
  const page = await load(service, start)
  assert.match(page.note, /read-only/i)
  assert.equal(row(page, channel).value, "Alpha")
  assert.equal(row(page, mode).value, "Off")
  assert.equal(row(page, "Voice").value, "On")
  assert.match(page.groups[0].note, /Machine settings can override/)
  assert.match(page.groups[1].note, /debug overlay requires the main Mac app/)
  assert.match(page.groups[1].note, /iOS Distribution to see signed builds in chat/)
  assert.doesNotMatch(page.groups[1].note, /live calls require/)
  assert.equal(page.voice_enabled, true)
  assert.equal(page.feed_enabled, true)
  assert.doesNotMatch(JSON.stringify(page), /private-/)
  assert.ok(rows(page).every((item) => !item.actions.length))
  assert.deepEqual(
    page.actions.map((item) => item.title),
    ["Refresh"]
  )
  const refresh = page.actions[0]
  assert.deepEqual(service(line(confirm(page, refresh))), rejected)

  data[settings].entries = [entry("updateChannel", "stable")]
  data[flags].flags[0].enabled = true
  data[flags].flags.find(({ id }) => id === "feed").enabled = false
  const next = await load(service, click(page, refresh.id))
  assert.equal(next.feed_enabled, false)
  assert.equal(row(next, "Feed").value, "Off")
  assert.equal(row(next, channel).value, "Stable")
  assert.equal(row(next, mode).value, "On")
  assert.ok(rows(next).every((item) => !item.actions.length))
  assert.deepEqual(reads, [flags, settings, flags, settings])
  assert.deepEqual(writes, [])
})

const switches = [
  ["Connected Agents", "connectedAgents", true, /MCP URL/],
  [mode, "developerMode", true, /debug overlay/],
  ["Feed", "feed", false, /@mention/],
  ["iOS Distribution", "iosDistribution", true, /without building or installing/],
  ["Sentry Integration Plugin", "sentryIntegrationPlugin", false, /polls/],
  ["Voice", "voice", false, /OpenAI API key/]
]

for (const [title, id, enabled, disclosure] of switches) {
  test(`${title} requires confirmation and changes just its own flag`, async (t) => {
    const { context, reads, writes } = fixture(t)
    const service = reader(context)
    const page = await load(service, start)
    const toggle = action(page, title)
    checkDisclosure(page, toggle)
    assert.ok(toggle.confirm.includes(title))
    assert.match(toggle.confirm, disclosure)
    assert.equal(row(page, title).checked, !enabled)
    assert.deepEqual(service(line(click(page, toggle.id))), rejected)
    assert.deepEqual(writes, [])

    const request = confirm(page, toggle)
    const saved = await load(service, request)
    assert.equal(row(saved, title).checked, enabled)
    if (id === "feed") assert.equal(saved.feed_enabled, enabled)
    assert.deepEqual(service(line(request)), rejected)
    assert.deepEqual(writes, [
      { method: "PUT", path: "feature-flags/" + id, body: { enabled }, status: 200 }
    ])
    assert.ok(reads.every((path) => [flags, settings, "info"].includes(path)))
  })
}

test("an unset channel allows both explicit choices and writes only a new updateChannel entry", async (t) => {
  const { context, data, reads, writes } = fixture(t, [entry("shareCrashReports", false)])
  const service = reader(context)
  const page = await load(service, start)
  assert.equal(row(page, channel).value, "Not synced")
  const stable = action(page, channel, "Use Stable")
  const alpha = action(page, channel, "Use Alpha")
  for (const button of [stable, alpha]) {
    checkDisclosure(page, button)
    assert.match(button.confirm, /Alpha.*unstable/)
    assert.match(button.confirm, /Blood releases are separate/)
    assert.match(button.confirm, /never checks for, downloads or installs updates/)
    assert.deepEqual(service(line(click(page, button.id))), rejected)
  }
  assert.deepEqual(writes, [])
  data[settings].entries.push(
    entry("private-key", "private-data", now + 3, 50),
    { ...entry("removed", null, now + 5, 8), deleted: true },
    entry("other", 42, now + 5, 1)
  )

  const saved = await load(service, confirm(page, alpha))
  assert.equal(row(saved, channel).value, "Alpha")
  assert.equal(row(saved, channel).actions.length, 1)
  const back = action(saved, channel, "Use Stable")
  assert.match(back.confirm, /from Alpha to Stable/)
  const reverted = await load(service, confirm(saved, back))
  assert.equal(row(reverted, channel).value, "Stable")
  assert.match(action(reverted, channel).confirm, /from Stable to Alpha/)
  const { deviceId } = writes[0].body.entries[0].timestamp
  assert.match(deviceId, /^[0-9a-f-]{36}$/)
  const expected = (value, counter) => ({
    method: "PUT",
    path: settings,
    status: 200,
    body: {
      entries: [{ key: "updateChannel", value, timestamp: { wallMs: now + 5, counter, deviceId } }]
    }
  })
  assert.deepEqual(writes, [expected("alpha", 9), expected("stable", 10)])
  assert.ok(reads.every((path) => [flags, settings, "info"].includes(path)))
  assert.doesNotMatch(JSON.stringify(reverted), /private-/)
})

test("a tombstone stays unset until an explicit selection and missing flags stay unsupported", async (t) => {
  const tombstone = { ...entry("updateChannel", "alpha"), deleted: true }
  const { context, data, writes } = fixture(t, [tombstone])
  data[flags].flags = [flag("private-future", true), flag("developerMode", false)]
  const service = reader(context)
  const page = await load(service, start)
  assert.equal(row(page, channel).value, "Not synced")
  assert.equal(row(page, "Voice").value, "Unsupported")
  assert.equal(row(page, "Feed").value, "Unsupported")
  assert.deepEqual(row(page, "Feed").actions, [])
  assert.equal(page.feed_enabled, false)
  assert.deepEqual(row(page, "Voice").actions, [])
  assert.equal(row(page, mode).checked, false)
  assert.doesNotMatch(JSON.stringify(page), /private-/)
  assert.deepEqual(writes, [])
  const saved = await load(service, confirm(page, action(page, channel, "Use Stable")))
  assert.equal(row(saved, channel).value, "Stable")
  const [change] = writes[0].body.entries
  assert.equal(change.timestamp.wallMs, now)
  assert.equal(change.timestamp.counter, 0)
})

const brokenReads = [
  [flags, new Error("private-error")],
  [flags, { flags: [flag("voice", true), flag("voice", false)] }],
  [flags, { flags: [flag("voice", "false")] }],
  [flags, { flags: [flag("voice", true), flag("voice/../other", false)] }],
  [settings, { namespace: "other", entries: [] }],
  [settings, { namespace: "settings", entries: [entry("updateChannel", "private-future")] }],
  [settings, { namespace: "settings", entries: [entry("other", 0, now, -1)] }],
  [
    settings,
    {
      namespace: "settings",
      entries: [entry("updateChannel", "alpha"), entry("updateChannel", "stable")]
    }
  ]
]

test("invalid or unavailable reads isolate the affected group and recover on Refresh", async (t) => {
  const { context, data, writes } = fixture(t)
  const service = reader(context)
  for (const [path, bad] of brokenReads) {
    const healthy = data[path]
    data[path] = bad
    const page = await load(service, start)
    const target = path === flags ? "Voice" : channel
    assert.equal(row(page, target).value, "Unavailable")
    assert.deepEqual(row(page, target).actions, [])
    assert.doesNotMatch(JSON.stringify(page), /private-/)
    const other = path === flags ? channel : "Voice"
    assert.ok(action(page, other).writing)
    data[path] = healthy
    const recovered = await load(service, click(page, page.actions[0].id))
    assert.ok(action(recovered, target).writing)
  }
  assert.deepEqual(writes, [])
})

const staleChanges = [
  [
    mode,
    (data) => {
      data.info.machineId = "replacement"
    }
  ],
  [
    channel,
    (data) => {
      data.info.version = "other"
    }
  ],
  [
    mode,
    (data) => {
      data.info.cloudDeviceId = "changed"
    }
  ],
  [
    mode,
    (data) => {
      data[flags].flags[0].enabled = true
    }
  ],
  [
    mode,
    (data) => {
      data[flags].flags.shift()
    }
  ],
  [
    mode,
    (data) => {
      data[flags].flags[0].description = "changed"
    }
  ],
  [
    channel,
    (data) => {
      data[settings].entries[0].timestamp.counter++
    }
  ],
  [
    channel,
    (data) => {
      data[settings].entries[0].deleted = true
    }
  ],
  [
    channel,
    (data) => {
      data[settings].entries.push(entry("other", 0, now, Number.MAX_SAFE_INTEGER))
    }
  ]
]

test("revalidation refuses stale targets, replacement servers and clock overflow before any write", async (t) => {
  const { context, data, writes } = fixture(t, [entry("updateChannel", "stable")])
  const original = structuredClone(data)
  const service = reader(context)
  for (const [title, change] of staleChanges) {
    Object.assign(data, structuredClone(original))
    const page = await load(service, start)
    change(data)
    await expectFailure(service, confirm(page, action(page, title)), "unconfirmed")
  }
  assert.deepEqual(writes, [])
})

test("a nonlocal context makes no requests and loss of write access cancels an open edit", async (t) => {
  const { context, reads, writes } = fixture(t)
  const remote = await developerPanel({ ...context, info: { ...context.info, kind: "remote" } })
  assert.deepEqual(rows(remote), [])
  assert.deepEqual(reads, [])
  const page = await developerPanel(context)
  delete context.write
  await assert.rejects(action(page, mode).change(), /verify/)
  assert.deepEqual(writes, [])
})

test("only one setting can consume a page even with overlapping changes", async (t) => {
  const { context, writes } = fixture(t)
  const page = await developerPanel(context)
  const save = action(page, channel, "Use Alpha").change({ value: "stable" })
  await assert.rejects(action(page, mode).change(), /Refresh/)
  const saved = await save
  assert.equal(row(saved, channel).value, "Alpha")
  await assert.rejects(action(page, channel, "Use Stable").change(), /Refresh/)
  assert.equal(writes.length, 1)
})

const failures = [
  [
    mode,
    (receipt) => {
      receipt.id = "voice"
    }
  ],
  [
    mode,
    (receipt) => {
      receipt.enabled = false
    }
  ],
  [
    mode,
    (_, data) => {
      data[flags].flags[0].enabled = false
    }
  ],
  [
    channel,
    (receipt) => {
      receipt.entries[0].timestamp.deviceId = "other-writer"
    }
  ],
  [
    channel,
    (receipt) => {
      receipt.entries[0].value = "stable"
    }
  ],
  [
    channel,
    (_, data) => {
      data[settings].entries[0].timestamp.counter++
    }
  ],
  [
    channel,
    (_, data) => {
      data[settings].entries[0].deleted = true
    }
  ],
  [
    channel,
    (_, data) => {
      data[settings] = new Error("private-failure")
    }
  ],
  [
    mode,
    (_, data) => {
      data.info.id = "replaced"
    }
  ],
  [
    mode,
    () => {
      throw new Error("private-write")
    }
  ]
]

test("a bad receipt or missing persisted change is unconfirmed and never retried automatically", async (t) => {
  const { context, data, writes } = fixture(t, [entry("updateChannel", "stable")])
  const original = structuredClone(data)
  const write = context.write.bind(context)
  for (const [title, corrupt] of failures) {
    Object.assign(data, structuredClone(original))
    context.write = async (...args) => {
      const receipt = await write(...args)
      corrupt(receipt, data)
      return receipt
    }
    const service = reader(context)
    const page = await load(service, start)
    const before = writes.length
    await expectFailure(service, confirm(page, action(page, title)), "unconfirmed")
    assert.equal(writes.length, before + 1)
  }
})
