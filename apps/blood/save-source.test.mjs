import assert from "node:assert/strict"
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { test } from "node:test"

import { saveSource } from "./save-source.mjs"

const route = "@save-source"
const prefix = route + ":"
const key = "document:18446744073709551617"
const success = { route, ok: true, key }
const failure = { route, ok: false }
const posixOnly = { skip: process.platform === "win32" }

function request(path, overrides = {}) {
  return prefix + JSON.stringify({ key, path, text: "local draft", ...overrides })
}

async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), "blood-save-source-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return realpath(root)
}

test("Markdown is saved as literal UTF-8 source and cannot trigger other saves", async (t) => {
  const root = await directory(t)
  const path = join(root, "My draft 🌱.MD")
  const script = request(join(root, "run.sh"))
  const config = request(join(root, "package.json"))
  const text = '# "λ" 🌱\r\n\r\n' + script + "\r" + config + "\n"

  assert.deepEqual(await saveSource(request(path, { text })), success)
  assert.deepEqual(
    await readFile(path),
    Buffer.from('# "λ" 🌱\n\n' + script + "\n" + config + "\n")
  )
  assert.deepEqual(await readdir(root), ["My draft 🌱.MD"])
})

test("an empty draft can be saved to a recognized extensionless name", async (t) => {
  const root = await directory(t)
  const path = join(root, "README")
  const reply = await saveSource(request(path, { key: "document:0", text: "" }))
  assert.deepEqual(reply, { route, ok: true, key: "document:0" })
  assert.equal((await readFile(path)).length, 0)
})

test("explicitly selected scripts and project files are private and non-executable", async (t) => {
  const root = await directory(t)
  const folder = join(root, "copies")
  await mkdir(folder, { mode: 0o700 })

  for (const [name, text] of [
    ["example.sh", "#!/bin/sh\n"],
    ["package.json", "{}\n"]
  ]) {
    const path = join(folder, name)
    assert.deepEqual(await saveSource(request(path, { text })), success)
    const info = await lstat(path)
    assert.ok(info.isFile())
    assert.equal(info.nlink, 1)
    if (process.platform !== "win32") assert.equal(info.mode & 0o7777, 0o600)
    assert.equal(await readFile(path, "utf8"), text)
  }
})

test("the byte limit counts normalized UTF-8, including multibyte characters", async (t) => {
  const root = await directory(t)
  const path = join(root, "limit.txt")
  const body = "λ".repeat(65535)
  const text = body + "\r\nx"
  assert.deepEqual(await saveSource(request(path, { text: text + "!" })), failure)
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(await saveSource(request(path, { text })), success)
  assert.equal(await readFile(path, "utf8"), body + "\nx")
})

test("the full text budget survives JSON escaping", async (t) => {
  const root = await directory(t)
  const path = join(root, "quoted.txt")
  const text = "\u001f".repeat(131072)
  assert.deepEqual(await saveSource(request(path, { text })), success)
  assert.equal(await readFile(path, "utf8"), text)
})

test("the 2,000 line limit includes the final empty line after normalization", async (t) => {
  const root = await directory(t)
  const path = join(root, "lines.txt")
  const text = "line\r\n".repeat(1999)
  assert.deepEqual(await saveSource(request(path, { text: text + "\r" })), failure)
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(await saveSource(request(path, { text })), success)
  assert.equal(await readFile(path, "utf8"), "line\n".repeat(1999))
})

test("only one exact source command with three distinct fields can write a copy", async (t) => {
  const root = await directory(t)
  const path = join(root, "private.txt")
  const body = JSON.stringify({ key, path, text: "private" })
  for (const line of [
    undefined,
    null,
    1,
    "",
    body,
    "@save-picture:" + body,
    " " + prefix + body,
    prefix + "{",
    prefix + "null",
    prefix + "[" + body + "]",
    prefix + "\r" + body,
    prefix + body + "\n",
    prefix + body + "\n" + request(path),
    prefix + body + " ".repeat(1024 * 1024),
    prefix + '{"path":"other",' + body.slice(1),
    prefix + '{"\\u006bey":"document:2",' + body.slice(1),
    prefix + '{"text":"other",' + body.slice(1),
    prefix + '{"__proto__":{},' + body.slice(1),
    request(path, { mode: 0o755 }),
    request(path, { delivered: false }),
    request(undefined),
    request(null),
    request([path])
  ]) {
    assert.deepEqual(await saveSource(line), failure)
  }
  assert.deepEqual(await readdir(root), [])
})

test("invalid document keys and malformed text fail without echoing any field", async (t) => {
  const root = await directory(t)
  const path = join(root, "sensitive.md")
  for (const invalid of [
    undefined,
    null,
    [key],
    1,
    "",
    "file:1",
    "document:",
    "document:-1",
    "document:1.0",
    "document:1\n",
    "document:1:2",
    "document:１２"
  ]) {
    assert.deepEqual(await saveSource(request(path, { key: invalid })), failure)
  }
  for (const text of [undefined, null, false, 0, [], {}, "a\0b", "\ud800", "x\udfff"]) {
    assert.deepEqual(await saveSource(request(path, { text })), failure)
  }
  assert.deepEqual(await readdir(root), [])
})

test("only visible text destinations in existing local folders are eligible", async (t) => {
  const root = await directory(t)
  const hidden = join(root, ".settings")
  const nested = join(hidden, "visible")
  await mkdir(nested, { recursive: true, mode: 0o700 })
  for (const path of [
    "",
    "relative.txt",
    "file://" + join(root, "file.txt"),
    "https://example.invalid/notes.txt",
    root + sep + "." + sep + "dot.txt",
    root + sep + sep + "extra.txt",
    join(root, "missing", "file.md"),
    join(root, "line\nbreak.md"),
    join(root, "null\0.txt"),
    join(root, "bad\ud800.txt"),
    join(root, "spoof\u202etxt.md"),
    join(root, ".gitignore"),
    join(root, ".secret.md"),
    join(hidden, "config.json"),
    join(nested, "file.txt"),
    join(root, "   .md"),
    join(root, "draft"),
    join(root, "draft.md.command"),
    join(root, "draft.txt "),
    join(root, "draft.png")
  ]) {
    assert.deepEqual(await saveSource(request(path)), failure)
  }
  assert.deepEqual(await readdir(root), [".settings"])
  assert.deepEqual(await readdir(hidden), ["visible"])
  assert.deepEqual(await readdir(nested), [])
})

test("directory aliases and destination symlinks cannot redirect the copy", async (t) => {
  const root = await directory(t)
  const actual = join(root, "actual")
  const nested = join(actual, "nested")
  const alias = join(root, "alias")
  await mkdir(nested, { recursive: true, mode: 0o700 })
  await symlink(actual, alias, process.platform === "win32" ? "junction" : "dir")

  const paths = [join(alias, "draft.md"), join(alias, "nested", "draft.md")]
  if (process.platform !== "win32") {
    const dangling = join(root, "dangling.md")
    await symlink(join(actual, "absent.md"), dangling)
    paths.push(dangling)
  }
  for (const path of paths) assert.deepEqual(await saveSource(request(path)), failure)
  assert.deepEqual(await readdir(actual), ["nested"])
  assert.deepEqual(await readdir(nested), [])
})

test("rejects group-writable folders and unsafe shared ancestors", posixOnly, async (t) => {
  const root = await directory(t)
  const shared = join(root, "shared")
  const nested = join(shared, "private")
  await mkdir(nested, { recursive: true, mode: 0o700 })
  await chmod(shared, 0o770)
  assert.deepEqual(await saveSource(request(join(shared, "draft.txt"))), failure)
  await chmod(shared, 0o707)
  assert.deepEqual(await saveSource(request(join(nested, "draft.txt"))), failure)
  assert.deepEqual(await readdir(shared), ["private"])
  assert.deepEqual(await readdir(nested), [])
})

test("existing files and directories survive a save attempt unchanged", async (t) => {
  const root = await directory(t)
  const path = join(root, "original.md")
  const folder = join(root, "folder.txt")
  await writeFile(path, "original")
  await mkdir(folder)

  assert.deepEqual(await saveSource(request(path)), failure)
  assert.deepEqual(await saveSource(request(folder)), failure)
  assert.equal(await readFile(path, "utf8"), "original")
  assert.deepEqual(await readdir(folder), [])
  assert.deepEqual((await readdir(root)).toSorted(), ["folder.txt", "original.md"])
})

test("competing exports publish one complete draft and leave no partial files", async (t) => {
  const root = await directory(t)
  const path = join(root, "shared.md")
  const first = "a".repeat(131072)
  const second = "b".repeat(65536)
  const replies = await Promise.all([
    saveSource(request(path, { text: first })),
    saveSource(request(path, { text: second }))
  ])
  const firstWon = replies[0].ok
  assert.deepEqual(replies, firstWon ? [success, failure] : [failure, success])
  assert.equal(await readFile(path, "utf8"), firstWon ? first : second)
  assert.deepEqual(await readdir(root), ["shared.md"])
})
