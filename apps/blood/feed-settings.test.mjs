import assert from "node:assert/strict"
import { test } from "node:test"

import { botReader } from "./bot-reader.mjs"
import { feedEnabled, serverReport, voiceEnabled } from "./settings-developer.mjs"
import { load, open } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

function flag(id, enabled) {
  return { id, enabled, title: id, description: "" }
}

function fixture(flags) {
  const reads = []
  async function get(path) {
    reads.push(path)
    if (path === "sync/settings") return { namespace: "settings", entries: [] }
    if (path !== "feature-flags") throw new Error("Unexpected read")
    if (flags instanceof Error) throw flags
    return { flags }
  }
  return { reads, get }
}

test("Feed and Voice checks distinguish missing flags from invalid responses", async () => {
  const older = fixture([flag("voice", true)])
  assert.equal(await feedEnabled(older.get), false)
  assert.equal(await voiceEnabled(older.get), true)

  const current = fixture([flag("feed", true), flag("voice", false)])
  assert.equal(await feedEnabled(current.get), true)
  assert.equal(await voiceEnabled(current.get), false)

  const invalid = fixture([flag("feed", true), flag("Feed", false)])
  await assert.rejects(feedEnabled(invalid.get))
  await assert.rejects(voiceEnabled(invalid.get))
})

test("server preferences report only enabled features from one validated flags read", async () => {
  const cases = [
    [[flag("voice", true), flag("feed", true)], true, true],
    [[flag("voice", false), flag("feed", true)], undefined, true],
    [[flag("voice", true)], true, undefined],
    [[flag("feed", false)], undefined, undefined],
    [[flag("voice", true), flag("feed", "false")], undefined, undefined],
    [new Error("Offline"), undefined, undefined]
  ]
  for (const [flags, voice, feed] of cases) {
    const { get, reads } = fixture(flags)
    const { server } = await serverReport(get)
    assert.deepEqual(reads, ["sync/settings", "feature-flags"])
    assert.equal(server.voice_enabled, voice)
    assert.equal(server.feed_enabled, feed)
  }
})

test("a failed settings read still stops the report before reading flags", async () => {
  const reads = []
  await assert.rejects(
    serverReport(async (path) => {
      reads.push(path)
      throw new Error("Offline")
    }),
    /Offline/
  )
  assert.deepEqual(reads, ["sync/settings"])
})

function enabledPage() {
  return { title: "Settings", feed_enabled: true, voice_enabled: true }
}

test("only Developer can forward a boolean Feed observation", async () => {
  const service = settingsService(
    {
      privacy: enabledPage,
      skills: enabledPage,
      developer: () => ({ title: "Developer", feed_enabled: "true" })
    },
    {}
  )
  const privacy = await load(service, { ...open, tab: "privacy" })
  assert.equal(privacy.voice_enabled, true)
  assert.equal(privacy.feed_enabled, undefined)
  assert.equal((await load(service)).feed_enabled, undefined)
  assert.equal((await load(service, { ...open, tab: "developer" })).feed_enabled, undefined)
})

async function launch(flags, { mode = "interactive", live = true, frame } = {}) {
  const { get, reads } = fixture(flags)
  const view = {}
  const { calls } = await botReader({ checkedRead: get, mode, live }, { frame, view })
  if (calls) await calls.close()
  return { reads, view }
}

test("read-only launch offers Feed without enabling calls", async () => {
  const { reads, view } = await launch([flag("feed", true), flag("voice", true)], {
    mode: "read-only",
    live: false
  })
  assert.deepEqual(reads, ["feature-flags"])
  assert.equal(view.feed_enabled, true)
  assert.equal(view.voice_enabled, undefined)
})

test("offline and framed launches do not check flags", async () => {
  for (const options of [{ live: false }, { frame: true }]) {
    const { reads, view } = await launch([flag("feed", true)], options)
    assert.deepEqual(reads, [])
    assert.equal(view.feed_enabled, undefined)
    assert.equal(view.voice_enabled, undefined)
  }
})

test("interactive launch shares the existing Mac flag check and fails closed", async () => {
  if (process.platform !== "darwin") {
    const { reads, view } = await launch([flag("feed", true)])
    assert.deepEqual(reads, [])
    assert.equal(view.feed_enabled, undefined)
    return
  }

  const cases = [
    [[flag("feed", true), flag("voice", true)], true, true],
    [[flag("feed", true), flag("voice", false)], false, true],
    [[flag("voice", true)], true, false],
    [new Error("Offline"), false, false]
  ]
  for (const [flags, voice, feed] of cases) {
    const { reads, view } = await launch(flags)
    assert.deepEqual(reads, ["feature-flags"])
    assert.equal(view.bot_calls, true)
    assert.equal(view.voice_enabled, voice)
    assert.equal(view.feed_enabled, feed)
  }
})
