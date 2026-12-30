import assert from "node:assert/strict"
import { Readable, Writable } from "node:stream"
import { test } from "node:test"

import { markupWriter } from "./markup.mjs"
import { serveReader } from "./reader.mjs"
import { Selections } from "./staging.mjs"

const key = "ee656f28-174b-4612-9f2f-833acd54c793"
const pix = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)
const stroke = {
  tool: "pen",
  ink: "blue",
  width: 0.01,
  points: [
    { x: 0.25, y: 0.15 },
    { x: 0.75, y: 0.8 }
  ]
}
const packet = { key, delivered: true, strokes: [stroke] }
const denied = { route: "@stage", ok: false }
const original = "Harbor 🪸.tiff"

function fixture(t, options = {}) {
  const files = new Selections({})
  t.after(() => files.close())
  const calls = []
  const markup = markupWriter(
    async (id) => {
      calls.push(id)
      return { bytes: pix, name: options.name ?? original }
    },
    options.verify ?? (() => true),
    options.render ??
      ((bytes, request) => {
        calls.push(JSON.parse(request.toString()))
        assert.deepEqual(bytes, pix)
        return pix
      })
  )
  return { files, markup, calls }
}

async function exchange(input, callbacks) {
  const packets = []
  const incoming = Readable.from([Buffer.from("@markup:" + input + "\n")])
  const outgoing = new Writable({
    write(chunk, encoding, done) {
      packets.push(chunk)
      done()
    }
  })
  await serveReader(
    "{}",
    () => {
      throw new Error("Unexpected route")
    },
    callbacks,
    incoming,
    outgoing
  )
  const [start, reply, end] = Buffer.concat(packets).toString().split("\n")
  assert.equal(start, "{}")
  assert.equal(end, "")
  return JSON.parse(reply)
}

test("the private reader sends only strokes to the renderer and preserves the source file name", async (t) => {
  const f = fixture(t)
  const reply = await exchange(JSON.stringify(packet), f)
  assert.equal(reply.ok, true)
  assert.equal(reply.route, "@stage")
  assert.equal(reply.asset.name, "Harbor 🪸 annotated.png")
  assert.notEqual(reply.asset.id, key)
  assert.deepEqual(await f.files.original(reply.asset.id), pix)
  assert.deepEqual(f.calls, [key, { strokes: [stroke] }])
})

test("a draft annotation does not consume, replace or upload the staged original", async (t) => {
  const f = fixture(t)
  const asset = await f.files.stagePng(pix, "Profile.png")
  const result = await exchange(JSON.stringify({ ...packet, key: asset.id, delivered: false }), f)
  assert.equal(result.ok, true)
  assert.notEqual(result.asset.id, asset.id)
  assert.deepEqual(f.files.uploadNames([asset.id, result.asset.id]), [
    "Profile.png",
    "Profile annotated.png"
  ])
  assert.deepEqual(await f.files.original(asset.id), pix)
  assert.deepEqual(f.calls, [{ strokes: [stroke] }])
})

test("invalid inputs never read a file, bind another handle or start drawing", async (t) => {
  const f = fixture(t)
  const invalid = [
    { path: "/tmp/a" },
    { key: "../" + key },
    { key: 5 },
    { delivered: 1 },
    { strokes: [] },
    { strokes: Array.from({ length: 129 }, () => structuredClone(stroke)) },
    ...[
      { width: 0 },
      { width: -1 },
      { width: 1.01 },
      { ink: "transparent" },
      { tool: "upload" },
      { points: [] },
      { points: [{ x: 0, y: 0, foo: 0 }] },
      { points: [{ x: 2, y: 0 }] },
      { points: Array.from({ length: 8193 }, () => ({ x: 0, y: 0 })) },
      { tool: "arrow", points: [{ x: 0, y: 1 }] },
      {
        tool: "ellipse",
        points: [
          { x: 0, y: 0 },
          { x: 0, y: 1 }
        ]
      },
      {
        tool: "arrow",
        points: [
          { x: 1, y: 0 },
          { x: 1, y: 0 }
        ]
      }
    ].map((change) => ({ strokes: [{ ...stroke, ...change }] }))
  ]
  for (const change of invalid)
    assert.deepEqual(await exchange(JSON.stringify({ ...packet, ...change }), f), denied)
  assert.deepEqual(await exchange("{", f), denied)
  assert.deepEqual(await exchange(" ".repeat(524288) + JSON.stringify(packet), f), denied)
  assert.deepEqual(f.calls, [])
})

test("an unavailable writer or staging permission cannot create a copy", async (t) => {
  const { files, markup, calls } = fixture(t)
  for (const callbacks of [{ files }, { markup }, {}]) {
    assert.deepEqual(await exchange(JSON.stringify(packet), callbacks), denied)
  }
  assert.deepEqual(calls, [])
})

test("losing identity during rendering rejects the result", async (t) => {
  let active = true
  const f = fixture(t, {
    verify: () => active,
    render: () => {
      active = false
      return pix
    }
  })
  assert.deepEqual(await exchange(JSON.stringify(packet), f), denied)
  assert.deepEqual(f.calls, [key])
})

test("invalid, unsupported and stale images fail without a new attachment", async (t) => {
  for (const name of ["../secret.png", "bad\u0000.png", "."]) {
    const f = fixture(t, { name })
    assert.deepEqual(await exchange(JSON.stringify(packet), f), denied)
    assert.deepEqual(f.calls, [key])
  }
  const f = fixture(t, { render: () => Buffer.from("bad") })
  assert.deepEqual(await exchange(JSON.stringify(packet), f), denied)
  assert.deepEqual(await exchange(JSON.stringify({ ...packet, delivered: false }), f), denied)
})

test("truncating a long filename preserves whole graphemes and the annotated suffix", async (t) => {
  const name = "👩🏽‍💻".repeat(16) + ".png"
  const f = fixture(t, { name })
  const result = await exchange(JSON.stringify(packet), f)
  assert.equal(result.ok, true)
  assert.match(result.asset.name, /^(?:👩🏽‍💻)+ annotated\.png$/u)
  assert.ok(Buffer.byteLength(result.asset.name) <= 255)
})
