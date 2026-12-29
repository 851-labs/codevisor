import assert from "node:assert/strict"
import { hash } from "node:crypto"
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { test } from "node:test"

import { documentServer } from "./save-document-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const digest = (content) => hash("sha256", content)
const original = "original\n"
const draft = "changed\n"
const byteLimit = 128 * 1024
const atLimits = "a\n".repeat(1999) + "λ".repeat(byteLimit / 2 - 1999)

async function openDocument(t, { content = original, beforePut } = {}) {
  const server = await documentServer(t, { content, beforePut })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const page = await client.open(server.tab)
  assert.equal(page.ok, true)
  assert.equal(page.document_save, true)
  assert.match(page.document_id, /^document:\d+$/)
  assert.equal(page.document_version, digest(content))
  assert.deepEqual(server.puts, [])

  async function save(text) {
    const reply = await client.saveDocument({
      route: page.route,
      key: page.document_id,
      version: page.document_version,
      ticket: "save-1",
      text
    })
    assert.equal(reply.route, "@save-document")
    return reply
  }

  return { ...server, client, page, save }
}

function assertSinglePut({ puts, path, page }, content) {
  assert.deepEqual(puts, [{ path, version: page.document_version, content }])
}

function assertFailure(reply, reason) {
  assert.equal(reply.ok, false)
  assert.equal(reply.reason, reason)
}

for (const [name, content, display, text, expected = text] of [
  ["CRLF on inserted lines", "a\r\nb\r\n", "a\nb\n", "a\n三\nb\n", "a\r\n三\r\nb\r\n"],
  ["a hidden UTF-8 BOM with CRLF", "\uFEFFone\r\n", "one\n", "café\n", "\uFEFFcafé\r\n"],
  ["LF without a final newline", "a\nb", "a\nb", "a\nlast"],
  ["Unicode without normalization", "café", "café", "cafe\u0301 🍤"],
  ["exactly 128 KiB and 2,000 lines", original, original, atLimits]
]) {
  test("Save preserves " + name, posixOnly, async (t) => {
    const server = await openDocument(t, { content })
    const { page, path, save } = server
    assert.equal(page.document, display)
    const reply = await save(text)
    assert.equal(reply.ok, true)
    assert.equal(reply.key, page.document_id)
    assert.equal(reply.ticket, "save-1")
    assert.equal(reply.document_version, digest(expected))
    assertSinglePut(server, expected)
    assert.deepEqual(readFileSync(path), Buffer.from(expected))
  })
}

test("Save keeps an intervening disk edit and reports a conflict", posixOnly, async (t) => {
  const server = await openDocument(t)
  writeFileSync(server.path, "external\n")
  assertFailure(await server.save(draft), "conflict")
  if (server.puts.length) assertSinglePut(server, draft)
  assert.equal(readFileSync(server.path, "utf8"), "external\n")
})

test("Save never retries a file_conflict received during PUT", posixOnly, async (t) => {
  const server = await openDocument(t, {
    beforePut({ path }) {
      writeFileSync(path, "external\n")
    }
  })
  assertFailure(await server.save(draft), "conflict")
  assertSinglePut(server, draft)
  assert.equal(readFileSync(server.path, "utf8"), "external\n")
})

test("Save refuses to recreate a file deleted after opening", posixOnly, async (t) => {
  const { path, puts, save } = await openDocument(t)
  unlinkSync(path)
  assertFailure(await save(draft), "rejected")
  assert.deepEqual(puts, [])
  assert.equal(existsSync(path), false)
})

for (const [field, mismatch] of [
  ["content", () => ({ content: "altered\n" })],
  ["version", () => ({ version: digest("altered\n") })],
  ["content and version", () => ({ content: "altered\n", version: digest("altered\n") })],
  ["path", (server) => ({ path: server.previewPath })],
  ["size", () => ({ size: Buffer.byteLength(draft) - 1 })]
]) {
  test("Save cannot confirm a 200 with mismatched " + field, posixOnly, async (t) => {
    const server = await openDocument(t, {
      beforePut({ path, content }) {
        writeFileSync(path, content)
        const body = {
          path,
          content,
          version: digest(content),
          size: Buffer.byteLength(content),
          writable: true,
          reason: null,
          ...mismatch(server)
        }
        return { status: 200, body }
      }
    })
    assertFailure(await server.save(draft), "unconfirmed")
    assertSinglePut(server, draft)
    assert.equal(readFileSync(server.path, "utf8"), draft)
  })
}

test("a lost response after writing never causes a second PUT", posixOnly, async (t) => {
  const server = await openDocument(t, {
    beforePut({ path, content }) {
      writeFileSync(path, content)
      return { disconnect: true }
    }
  })
  assertFailure(await server.save(draft), "unconfirmed")
  const reopened = await server.client.open(server.tab)
  assert.equal(reopened.document, draft)
  assertSinglePut(server, draft)
})

for (const [name, content, text, reason = "rejected"] of [
  ["one extra UTF-8 byte", original, atLimits + "x"],
  ["2,001 lines", original, "a\n".repeat(2000)],
  ["CRLF expansion past 128 KiB", "a\r\n", "a".repeat(byteLimit - 1) + "\n", "limit"],
  ["a restored BOM past 128 KiB", "\uFEFFa", "a".repeat(byteLimit - 2), "limit"],
  ["a newly introduced byte order marker", original, "\uFEFFnew"],
  ["an embedded NUL", original, "before\0after"]
]) {
  test("Save rejects " + name + " without a PUT", posixOnly, async (t) => {
    const { path, puts, save } = await openDocument(t, { content })
    assertFailure(await save(text), reason)
    assert.equal(puts.length, 0)
    assert.deepEqual(readFileSync(path), Buffer.from(content))
  })
}
