import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"

import { fileType, reference, sameAttachments } from "./upload-rules.mjs"

const id = "a0ec045e-42a2-45cc-a973-85557eb6c84b"
const createdAt = "2026-04-13T17:10:00.123Z"
const maxBytes = 500 * 1024 * 1024
const staged = Object.freeze({
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 5,
  sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
})
const receipt = Object.freeze({ id, ...staged, kind: "file", createdAt })
const notes = Object.freeze({
  fileId: id,
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 5,
  kind: "file"
})
const image = Object.freeze({
  fileId: "1f650287-2259-4315-90fa-184c3d31f315",
  name: "shot.png",
  mimeType: "image/png",
  sizeBytes: 492,
  kind: "image"
})

test("a flat upload receipt becomes a frozen prompt reference without server or local data", () => {
  const raw = Object.freeze({ ...receipt, preview: true })
  const local = Object.freeze({ ...staged, header: Buffer.from("hello") })
  const ref = reference(raw, local)
  assert.deepEqual(ref, notes)
  assert.ok(Object.isFrozen(ref))
  assert.throws(() => reference({ file: receipt }, local), { name: "Error" })
  assert.throws(() => reference(notes, local), { name: "Error" })
})

test("only the name cleanup performed by the upload route is allowed", () => {
  for (const [name, saved] of [
    ["../evil/pic.txt", "_evil_pic.txt"],
    ["...a:b\\c\0d.txt", "a_b_c_d.txt"],
    ["...", "attachment"],
    [".résumé + 月.txt", "résumé + 月.txt"]
  ]) {
    const local = { ...staged, name }
    assert.equal(reference({ ...receipt, name: saved }, local).name, saved)
    assert.throws(() => reference({ ...receipt, name }, local), { name: "Error" })
  }

  const local = { ...staged, name: ".notes.txt" }
  assert.throws(() => reference({ ...receipt, name: "Notes.txt" }, local), { name: "Error" })
  assert.throws(() => reference({ ...receipt, name: "notes.txt " }, local), { name: "Error" })
})

test("the server strips Content-Type parameters and honors image types without magic bytes", () => {
  const header = Buffer.from("<svg/>")
  const local = {
    name: "vector.svg",
    mimeType: "image/svg+xml; charset=utf-8",
    header,
    sizeBytes: header.length,
    sha256: createHash("sha256").update(header).digest("hex")
  }
  const raw = {
    id,
    name: "vector.svg",
    mimeType: "image/svg+xml",
    sizeBytes: 6,
    sha256: local.sha256,
    kind: "image",
    createdAt
  }
  assert.equal(reference(raw, local).mimeType, "image/svg+xml")
  assert.throws(() => reference({ ...raw, kind: "file" }, local), { name: "Error" })
  assert.throws(() => reference({ ...raw, mimeType: local.mimeType }, local), { name: "Error" })
})

test("the staged prefix confirms the server's exact image signatures and offsets", () => {
  const binary = "application/octet-stream"
  const samples = [
    [binary, Buffer.from([0x89, 0x50, 0x4e, 0x47]), "image"],
    [binary, Uint8Array.of(0xff, 0xd8, 0xff), "image"],
    ["text/plain", Buffer.from("GIF8"), "image"],
    ["video/webm", Buffer.from("12345678WEBP" + "x".repeat(32)), "image"],
    [binary, Buffer.from("WEBP12345678"), "file"],
    [binary, Buffer.from("RIFF1234WEB"), "file"],
    [binary, Buffer.from("GIF9"), "file"],
    [binary, Buffer.from([0x89, 0x50, 0x4e]), "file"],
    [binary, Buffer.from([0xff, 0xd8]), "file"]
  ]
  for (const [mimeType, bytes, kind] of samples) {
    const metadata = {
      name: "raw.bin",
      mimeType,
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex")
    }
    const raw = { ...metadata, id, createdAt, kind }
    const local = { ...metadata, header: bytes.subarray(0, 32) }
    assert.equal(reference(raw, local).kind, kind)
    const opposite = kind === "image" ? "file" : "image"
    assert.throws(() => reference({ ...raw, kind: opposite }, local), { name: "Error" })
  }
})

test("without a header, a non-image MIME can still carry a server-sniffed image", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9])
  const local = {
    name: "raw.bin",
    mimeType: "application/octet-stream",
    sizeBytes: jpeg.length,
    sha256: createHash("sha256").update(jpeg).digest("hex")
  }
  const raw = { ...local, id, createdAt, kind: "image" }
  const ref = reference(raw, local)
  assert.equal(ref.kind, "image")
  assert.equal(ref.mimeType, "application/octet-stream")
  assert.equal(sameAttachments([{ ...ref }], [ref]), true)
  const tooShort = { ...local, sizeBytes: 2 }
  assert.throws(() => reference({ ...raw, sizeBytes: 2 }, tooShort), { name: "Error" })
})

test("a supplied header must be the first 32 bytes or the entire shorter file", () => {
  for (const header of [null, "hello", [1, 2, 3, 4, 5], Buffer.alloc(4), Buffer.alloc(6)]) {
    assert.throws(() => reference(receipt, { ...staged, header }), { name: "Error" })
  }
  const local = { ...staged, sizeBytes: 100, header: Buffer.alloc(33) }
  assert.throws(() => reference({ ...receipt, sizeBytes: 100 }, local), { name: "Error" })
})

test("the upload route accepts zero bytes and the inclusive 500 MiB limit", () => {
  const empty = { ...staged, sizeBytes: 0, sha256: createHash("sha256").digest("hex") }
  const zero = reference({ ...receipt, ...empty }, { ...empty, header: Buffer.alloc(0) })
  assert.equal(zero.sizeBytes, 0)

  const maximum = { ...staged, sizeBytes: maxBytes }
  assert.equal(reference({ ...receipt, ...maximum }, maximum).sizeBytes, maxBytes)
})

test("the receipt requires a lowercase UUIDv4 and a canonical UTC creation time", () => {
  for (const invalid of [
    { id: undefined, fileId: id },
    { id: [id] },
    { id: "file-1" },
    { id: id.toUpperCase() },
    { id: "a0ec045e-42a2-15cc-a973-85557eb6c84b" },
    { id: "a0ec045e-42a2-45cc-7973-85557eb6c84b" },
    { createdAt: null },
    { createdAt: [createdAt] },
    { createdAt: "2026-02-29T01:00:00.000Z" },
    { createdAt: "2026-04-13" },
    { createdAt: "2026-04-13T17:10:00.123+00:00" }
  ]) {
    assert.throws(() => reference({ ...receipt, ...invalid }, staged), { name: "Error" })
  }
})

test("missing fields and mismatches fail with a generic error that omits private data", () => {
  for (const value of [undefined, null, [], false, Object.create(receipt)]) {
    assert.throws(() => reference(value, staged), { name: "Error" })
    assert.throws(() => reference(receipt, value), { name: "Error" })
  }
  for (const key of Object.keys(receipt)) {
    const partial = { ...receipt }
    delete partial[key]
    assert.throws(() => reference(partial, staged), { name: "Error" }, key)
  }
  for (const key of Object.keys(staged)) {
    const partial = { ...staged }
    delete partial[key]
    assert.throws(() => reference(receipt, partial), { name: "Error" }, key)
  }
  for (const change of [
    { name: "private.txt" },
    { mimeType: "text/markdown" },
    { sizeBytes: 6 },
    { sha256: "a".repeat(64) },
    { kind: "video" }
  ]) {
    assert.throws(
      () => reference({ ...receipt, ...change }, staged),
      (error) => {
        assert.equal(error.constructor, Error)
        assert.doesNotMatch(error.message, /private|notes|markdown|video|a{64}|2cf24dba|a0ec045e/)
        return true
      }
    )
  }
})

test("matching malformed metadata cannot validate itself", () => {
  for (const invalid of [
    { name: ["notes.txt"] },
    { name: "notes\n.txt" },
    { name: "notes\u202e.txt" },
    { name: "\ud800" },
    { mimeType: "image" },
    { mimeType: "text/" },
    { mimeType: "text/plain/extra" },
    { mimeType: "text/*" },
    { mimeType: "text/plain\n" },
    { mimeType: "te.xt/plain" },
    { sizeBytes: "5" },
    { sizeBytes: 1.5 },
    { sizeBytes: -1 },
    { sizeBytes: maxBytes + 1 },
    { sha256: [staged.sha256] },
    { sha256: staged.sha256.toUpperCase() },
    { sha256: "f".repeat(63) },
    { sha256: "z".repeat(64) }
  ]) {
    const local = { ...staged, ...invalid }
    assert.throws(() => reference({ ...receipt, ...invalid }, local), { name: "Error" })
  }
})

test("an omitted queue or transcript field and an empty attachment list are equivalent", () => {
  for (const empty of [undefined, null, []]) {
    for (const other of [undefined, null, []]) assert.equal(sameAttachments(empty, other), true)
    assert.equal(sameAttachments([notes], empty), false)
    assert.equal(sameAttachments(empty, [notes]), false)
  }
  for (const malformed of [false, "", 0, {}, { length: 0 }]) {
    assert.equal(sameAttachments(malformed, []), false)
    assert.equal(sameAttachments([], malformed), false)
  }
})

test("the echo must preserve order and all five values but may add server metadata", () => {
  const expected = Object.freeze([notes, image])
  const first = { kind: "file", fileId: id, ...staged, createdAt }
  const second = { ...image, width: 640 }
  assert.equal(sameAttachments([first, second], expected), true)
  assert.equal(sameAttachments([second, first], expected), false)
  assert.equal(sameAttachments([first], expected), false)
  assert.equal(sameAttachments([first, second, notes], expected), false)

  for (const change of [
    { fileId: "f54d969d-a745-4563-b56b-18d39c5ca711" },
    { name: "Notes.txt" },
    { mimeType: "text/markdown" },
    { sizeBytes: 6 },
    { kind: "image" }
  ]) {
    assert.equal(sameAttachments([{ ...first, ...change }, second], expected), false)
  }
})

test("matching malformed references and sparse arrays never confirm delivery", () => {
  for (const value of [
    null,
    undefined,
    receipt,
    { ...notes, fileId: "file-1" },
    { ...notes, name: " " },
    { ...notes, name: "../notes.txt" },
    { ...notes, mimeType: "text/plain; charset=utf-8" },
    { ...notes, sizeBytes: -1 },
    { ...notes, kind: "document" },
    { ...image, kind: "file" }
  ]) {
    assert.equal(sameAttachments([value], [value]), false)
  }
  assert.equal(sameAttachments(Array(1), Array(1)), false)
})

test("ten distinct file IDs may share a basename, but duplicate IDs and eleven files fail", () => {
  const files = Array.from({ length: 10 }, (_, index) => ({
    ...notes,
    fileId: "a0ec045e-42a2-45cc-a973-85557eb6c84" + index
  }))
  assert.equal(sameAttachments(structuredClone(files), files), true)
  const repeated = [notes, image, { ...notes, name: "copy.txt" }]
  assert.equal(sameAttachments(structuredClone(repeated), repeated), false)
  const excessive = [...files, image]
  assert.equal(sameAttachments(structuredClone(excessive), excessive), false)
})

test("the last basename extension selects the upload type for common preview formats", () => {
  for (const [name, type] of [
    ["shot.PNG", "image/png"],
    ["photo.JpEg", "image/jpeg"],
    ["animated.gif", "image/gif"],
    ["still.webp", "image/webp"],
    ["vector.svg", "image/svg+xml"],
    ["clip.MOV", "video/quicktime"],
    ["recording.m4a", "audio/m4a"],
    ["instructions.pdf", "application/pdf"],
    ["report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["archive.tar.gz", "application/gzip"],
    ["changes.diff", "text/x-diff"],
    ["ui.blood", "text/plain"],
    ["client.ts", "text/typescript"],
    ["payload.json", "application/json"],
    ["guide.mdx", "text/markdown"],
    ["src/.gitignore", "text/plain"],
    ["folder.jpg/file", "application/octet-stream"],
    ["hidden/.png", "application/octet-stream"],
    ["photo.png.unknown", "application/octet-stream"],
    ["notes.constructor", "application/octet-stream"]
  ]) {
    assert.equal(fileType(name), type, name)
  }
})
