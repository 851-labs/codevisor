import assert from "node:assert/strict"
import test from "node:test"

import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { settingsService } from "./settings-service.mjs"
import {
  action,
  failure,
  finish,
  line,
  mutations,
  page,
  pipe,
  start
} from "./settings-transport-fixture.mjs"
import { voiceAudio, voicePanel } from "./settings-voice.mjs"
import { managedClient, worktree } from "./worktree.mjs"

function fixture() {
  const info = { kind: "local", id: "local", machineId: "test", version: "dev" }
  const voices = ["Marin", "Pearl"].map((title) => ({
    title,
    id: title.toLowerCase(),
    detail: "Recorded sample"
  }))
  const value = { voice: "marin", hasApiKey: false, voices }
  const flag = { id: "voice", title: "Voice", description: "Voice settings", enabled: true }
  const data = { info, "voice/settings": value, "feature-flags": { flags: [flag] } }
  const reads = []
  const writes = []
  const context = {
    info: structuredClone(info),
    secureFields: true,
    audioPlayback: true,
    async get(path) {
      reads.push(path)
      assert.ok(Object.hasOwn(data, path))
      return structuredClone(data[path])
    },
    async write(method, path, body, status) {
      writes.push({ method, path, body, status })
      if (path === "voice/previews") return { voice: body.voice, audio: sample() }
      assert.equal(path, "voice/settings")
      if (body.apiKey !== undefined) value.hasApiKey = Boolean(body.apiKey)
      if (body.voice !== undefined) value.voice = body.voice
      return structuredClone(value)
    }
  }
  return { context, value, flag, reads, writes, info }
}

function sample(size = 4800) {
  const bytes = Buffer.alloc(44 + size)
  bytes.write("RIFF", 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write("WAVEfmt ", 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(24000, 24)
  bytes.writeUInt32LE(48000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write("data", 36)
  bytes.writeUInt32LE(size, 40)
  return bytes.toString("base64")
}

test("disabled Voice reads only flags, and a viewer gets no mutation controls", async () => {
  const { context, flag, reads, value } = fixture()
  flag.enabled = false
  assert.deepEqual((await voicePanel(context)).groups, [])
  assert.deepEqual(reads, ["feature-flags"])
  flag.enabled = true
  delete context.write
  value.hasApiKey = true
  value.apiKey = "a private fixture value"
  const panel = await voicePanel(context)
  assert.equal(panel.groups[0].rows[0].value, "Saved")
  assert.equal(panel.groups[1].rows[0].value, "Selected")
  for (const row of panel.groups.flatMap((group) => group.rows)) assert.deepEqual(row.actions, [])
  assert.ok(!JSON.stringify(panel).includes(value.apiKey))
})

test("secure key entry stays separate from voice selection and clears on submission", async () => {
  const { context, writes } = fixture()
  const open = settingsService({ voice: voicePanel }, context)
  const initial = await page(open, start("voice"))
  const form = await page(open, action(initial, "Add Key…"))
  assert.equal(form.fields[0].secret, true)
  const request = action(form, "Save")
  request.fields[0].value = "  fake-setting-value  "
  assert.deepEqual(open(line({ ...request, confirmed: false })), failure)
  assert.equal(writes.length, 0)
  const result = await page(open, request)
  assert.ok(!JSON.stringify(result).includes("fake-setting-value"))
  assert.deepEqual(result.fields, [])
  assert.deepEqual(open(line(request)), failure)
  const selected = await page(open, action(result, "Select"))
  assert.equal(selected.groups[1].rows[1].value, "Selected")
  const removed = await page(open, action(selected, "Remove"))
  assert.equal(removed.groups[0].rows[0].value, "Not set")
  assert.deepEqual(
    writes.map((w) => w.body),
    [{ apiKey: "fake-setting-value" }, { voice: "pearl" }, { apiKey: "" }]
  )
})

test("key entry requires protected controls, but selecting a voice does not", async () => {
  const { context } = fixture()
  context.secureFields = false
  const view = await voicePanel(context)
  assert.deepEqual(view.groups[0].rows[0].actions, [])
  assert.equal(view.groups[1].rows[1].actions[0].title, "Select")
})

test("voice actions reject stale ownership, key changes, disabled flags and catalog drift", async () => {
  for (const fault of ["machine", "flag", "key", "catalog", "current", "title"]) {
    const { context, info, flag, value, writes } = fixture()
    const view = await voicePanel(context)
    if (fault === "machine") info.machineId = "new"
    if (fault === "flag") flag.enabled = false
    if (fault === "key") value.hasApiKey = true
    if (fault === "catalog") value.voices.pop()
    if (fault === "current") value.voice = "pearl"
    if (fault === "title") value.voices[1].title = "Other"
    await assert.rejects(view.groups[1].rows[1].actions[0].change())
    assert.deepEqual(writes, [])
  }
})

test("a voice change requires a verified receipt and subsequent reread and never repeats", async () => {
  for (const error of ["receipt", "persistence", "unknown"]) {
    const { context, value } = fixture()
    let writes = 0
    context.write = async () => {
      writes++
      if (error === "unknown") throw new Error("unavailable")
      if (error === "receipt") return value
      return { ...value, voice: "pearl" }
    }
    const view = await voicePanel(context)
    const change = view.groups[1].rows[1].actions[0].change
    await assert.rejects(change())
    await assert.rejects(change())
    assert.equal(writes, 1)
  }
})

test("only confirmed Mac playback receives one matching sample outside the settings model", async () => {
  const { context, value, writes } = fixture()
  value.hasApiKey = true
  const open = settingsService({ voice: voicePanel }, context)
  const view = await page(open, start("voice"))
  const button = action(view, "Preview")
  assert.equal(button.confirmed, true)
  assert.deepEqual(open(line({ ...button, confirmed: false })), failure)
  assert.deepEqual(writes, [])
  const result = await finish(open, button)
  assert.equal(result.voice_clip, sample())
  assert.ok(!JSON.stringify(result.panel).includes(sample()))
  assert.deepEqual(open(line({ task: result.key })), failure)
  assert.deepEqual(writes, [
    { method: "POST", path: "voice/previews", body: { voice: "marin" }, status: 201 }
  ])
})

test("voice samples are bounded canonical mono 24 kHz PCM WAV files", () => {
  const audio = sample()
  const voice = "marin"
  const full = sample(720000)
  assert.equal(voiceAudio({ audio: full, voice }, voice), full)
  for (const invalid of [audio + "\n", sample(0), sample(1), sample(720002), undefined, ""]) {
    assert.throws(() => voiceAudio({ audio: invalid, voice }, voice))
  }
  assert.throws(() => voiceAudio({ audio, voice }, "pearl"))
  for (const offset of [0, 4, 8, 16, 20, 22, 24, 28, 32, 34, 36, 40]) {
    const bytes = Buffer.from(audio, "base64")
    bytes[offset] ^= 1
    assert.throws(() => voiceAudio({ audio: bytes.toString("base64"), voice }, voice))
  }
})

for (const mode of ["interactive", "read-only"]) {
  test(
    "the " + mode + " reader gates voice visibility and honors exact confirmed routes",
    async (t) => {
      const { value, flag } = fixture()
      value.hasApiKey = true
      const routes = {
        "POST /v1/voice/previews": (body) => {
          assert.deepEqual(body, { voice: "marin" })
          return { status: 201, body: { ...body, audio: sample(720000) } }
        },
        "PUT /v1/voice/settings": (body) => {
          assert.deepEqual(body, { voice: "pearl" })
          value.voice = body.voice
          return { status: 200, body: value }
        }
      }
      const portable = process.platform === "win32"
      const server = await (portable ? localServer : managedServer)(t, { routes })
      const { pages } = server
      pages.set("/v1/sync/settings", { namespace: "settings", entries: [] })
      pages.set("/v1/feature-flags", { flags: [flag] })
      pages.set("/v1/voice/settings", value)
      let client
      if (portable) client = await worktree(server.root, { live: mode === "interactive" })
      else client = await managedClient(server.home, mode)
      t.after(() => client.close())
      const open = await pipe(t, client.open)
      assert.equal((await open("@server-preferences")).server.voice_enabled, true)
      const panel = await page(open, start("voice"))
      assert.equal(panel.groups[0].rows[0].value, "Saved")
      if (mode === "interactive") {
        const saved = await page(open, action(panel, "Select"))
        assert.equal(saved.groups[1].rows[1].value, "Selected")
        assert.deepEqual(mutations(server), ["PUT /v1/voice/settings"])
        if (process.platform === "darwin") {
          const button = action(saved, "Preview")
          assert.deepEqual(await open(line({ ...button, confirmed: false })), failure)
          const preview = await finish(open, button)
          assert.equal(preview.voice_clip?.length, 960060)
          assert.ok(preview.voice_clip === sample(720000))
          assert.deepEqual(mutations(server), ["PUT /v1/voice/settings", "POST /v1/voice/previews"])
        }
      } else {
        assert.deepEqual(panel.groups[1].rows[1].actions, [])
        assert.deepEqual(mutations(server), [])
      }
      flag.enabled = false
      assert.equal((await open("@server-preferences")).server.voice_enabled, undefined)
      assert.deepEqual((await page(open, start("voice"))).groups, [])
    }
  )
}
