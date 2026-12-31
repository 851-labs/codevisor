import assert from "node:assert/strict"
import { test } from "node:test"

import { botActivity } from "./bot-events.mjs"
import { botHistory } from "./bot-history.mjs"
import { conversation } from "./conversation.mjs"
import { chat, createdAt, messageId, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { iosBuildRows } from "./ios-builds.mjs"
import { managedClient } from "./worktree.mjs"

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const expiresAt = Date.parse("2030-10-15T12:00:00Z")
const build = {
  buildId: "test-build",
  title: "Field Guide",
  version: "42",
  marketingVersion: "1.8",
  expiresAt
}
const flag = { id: "iosDistribution", title: "iOS Distribution", description: "", enabled: true }
const correct = { title: "Field Guide", version: "1.8 (42)", expires_ms: expiresAt }

async function enabled(path) {
  assert.equal(path, "feature-flags")
  return { flags: [flag] }
}

function sample(fields = {}) {
  const { expected, detail } = chat()
  const item = {
    role: "assistant",
    sequence: 1,
    id: messageId,
    sessionId,
    text: "Open on your phone.",
    createdAt,
    phase: "final",
    isGenerating: false,
    iosBuilds: [build],
    ...fields
  }
  detail.items = [item]
  mirrorTranscript(detail)
  return { expected, detail, item }
}

async function view({ expected, detail }, get = enabled) {
  const builds = await iosBuildRows(get, detail, expected.id)
  return conversation(expected, detail, { builds })
}

test("signed iOS handoffs expose display labels and expiry without build, routing or installation metadata", async () => {
  const value = sample({
    iosBuilds: [
      { ...build, machineId: "other-server", sessionId },
      build,
      { ...build, buildId: "two", marketingVersion: "", version: "43" }
    ]
  })
  const { lines } = await view(value)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].text, value.item.text)
  assert.deepEqual(lines[0].builds, [correct, { ...correct, version: "Build 43" }])
})

test("a signed build can arrive alone or before the assistant finishes", async () => {
  for (const isGenerating of [false, true]) {
    const item = sample({ text: "", isGenerating })
    const { lines } = await view(item)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].text, "")
    assert.deepEqual(lines[0].builds, [correct])
    if (isGenerating) assert.equal(lines[0].streaming, true)
    const turnedOff = await view(item, async () => ({ flags: [] }))
    assert.deepEqual(turnedOff.lines, [])
  }
})

test("the reader never fetches a build or emits a private page, unverified owner, conflicting mirror or title", async () => {
  for (const changes of [
    { role: "user" },
    { private: true },
    { _meta: { isHidden: true } },
    { channel: "analysis" },
    { id: "/bad" }
  ]) {
    const { lines } = await view(sample(changes))
    assert.ok(!JSON.stringify(lines).includes(build.title))
  }
  await assert.rejects(view(sample({ sessionId: "elsewhere" })), /Chat identity changed/)
  const hidden = sample()
  hidden.detail.isPrivate = true
  assert.deepEqual((await view(hidden)).lines, [])
  const conflict = sample()
  conflict.detail.conversation[0].iosBuilds = [{ ...build, title: "Different" }]
  assert.equal((await view(conflict)).lines[0].builds, undefined)
  const invalid = [
    { private: true },
    { secret: "extra" },
    { buildId: "bad/" },
    { machineId: "/remote" },
    { sessionId: "invalid" },
    { title: "\u202einvisible" },
    { title: "\x01" },
    { title: "<codevisor-event>" },
    { title: "https://example.test/?token=1" },
    { version: "" },
    { version: 4 },
    { marketingVersion: null },
    { marketingVersion: " " },
    { title: "X".repeat(257) },
    { expiresAt: "before" },
    { expiresAt: -1 },
    { expiresAt: 1.25 }
  ]
  for (const change of invalid) {
    const { lines } = await view(sample({ iosBuilds: [{ ...build, ...change }] }))
    assert.equal(lines[0].builds, undefined, JSON.stringify(change))
    assert.equal(lines[0].text, "Open on your phone.")
  }
})

test("missing, ambiguous, disabled and unavailable flags withhold builds while preserving visible messages", async () => {
  for (const response of [
    { flags: [] },
    { flags: [flag, flag] },
    { flags: [{ ...flag, enabled: false }] },
    { flags: null },
    new Error("offline")
  ]) {
    let reads = 0
    const { lines } = await view(sample(), async () => {
      reads++
      if (response instanceof Error) throw response
      return response
    })
    assert.equal(reads, 1)
    assert.equal(lines[0].text, "Open on your phone.")
    assert.equal(lines[0].builds, undefined)
  }
  let reads = 0
  const noBuilds = sample({ iosBuilds: [] })
  await view(noBuilds, async () => {
    reads++
    return enabled("feature-flags")
  })
  assert.equal(reads, 0)
})

test("the app icon is bounded RGBA and invalid icons fall back without dropping the build", async () => {
  const { lines } = await view(
    sample({
      iosBuilds: [png, "invalid", png + "=", png.repeat(800)].map((iconPNGBase64, i) => ({
        ...build,
        buildId: "icon-" + i,
        iconPNGBase64
      }))
    })
  )
  const [first, ...others] = lines[0].builds
  assert.equal(first.icon.width, 1)
  assert.equal(first.icon.height, 1)
  assert.equal(Buffer.from(first.icon.rgba, "base64").length, 4)
  assert.ok(!JSON.stringify(first).includes(png))
  assert.deepEqual(others, [correct, correct, correct])
})

test("a page bounds images and cards while preferring the newest builds", async () => {
  const value = sample()
  value.detail.items = Array.from({ length: 32 }, (_, sequence) => ({
    ...value.item,
    id: "item-" + sequence,
    sequence,
    iosBuilds: [0, 1].map((i) => ({
      ...build,
      buildId: "app-" + sequence + "-" + i,
      iconPNGBase64: png
    }))
  }))
  mirrorTranscript(value.detail)
  const reply = await view(value)
  const cards = reply.lines.flatMap((line) => line.builds ?? [])
  assert.equal(cards.length, 32)
  assert.equal(cards.filter((card) => card.icon).length, 4)
  assert.equal(reply.lines.at(-1).builds.length, 2)
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) < 1024 * 1024)
})

test("personal bot handoffs appear chronologically without rendering internal assistant prose", async () => {
  const owner = { id: "a", session: sessionId, server: "m", project: "p", workspace: "w" }
  const at = Date.parse(createdAt)
  const messages = [-1, 1].map((s, i) => ({
    id: "delivered-" + i,
    sessionId,
    sequence: i + 1,
    createdAt: new Date(at + s * 1000).toISOString(),
    sender: "bot",
    text: "Delivery " + i
  }))
  const { item } = sample({ text: "Private working text" })
  const events = await botActivity(owner, { items: [item], hasNewer: false }, enabled)
  const { lines } = botHistory(
    owner,
    { messages, hasMore: false, working: false },
    new Date(at),
    events
  )
  assert.deepEqual(
    lines.map((row) => row.text),
    ["Delivery 0", "", "Delivery 1"]
  )
  assert.deepEqual(lines[1].builds, [correct])
  assert.ok(!JSON.stringify(lines).includes(item.text))
  for (const items of [
    [item, item],
    [{ ...item, sessionId: "no" }],
    [{ ...item, private: true }]
  ]) {
    assert.deepEqual(await botActivity(owner, { items }, enabled), [])
  }
})

for (const mode of ["interactive", "read-only"]) {
  test(
    mode +
      " shows current and earlier iOS cards through the managed reader with no install requests",
    { skip: process.platform === "win32" },
    async (t) => {
      const server = await historyServer(t)
      server.pages.set("/v1/feature-flags", { flags: [flag] })
      server.items.at(-1).iosBuilds = [build]
      server.items[43].iosBuilds = [{ ...build, buildId: "older", expiresAt: 100 }]
      server.refresh()
      const client = await managedClient(server.home, mode)
      t.after(() => client.close())
      const page = await client.open(sessionId)
      assert.deepEqual(page.lines.at(-1).builds, [correct])
      const older = await client.open("history:" + sessionId + ":" + page.before)
      assert.deepEqual(older.lines.find((line) => line.position === 43)?.builds, [
        { ...correct, expires_ms: 100 }
      ])
      server.pages.set("/v1/feature-flags", { flags: [] })
      const closed = await client.open(sessionId)
      assert.equal(closed.lines.at(-1).builds, undefined)
      assert.deepEqual(
        server.requests.filter((path) => !path.startsWith("GET ") || path.includes("/ios/")),
        []
      )
    }
  )
}
