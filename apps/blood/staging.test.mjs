import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { Selections, selection } from "./staging.mjs"

const icon = fileURLToPath(new URL("../www/public/codevisor-icon.png", import.meta.url))

async function fixture(t, send, maxBytes) {
  const root = await mkdtemp(join(tmpdir(), "blood-selection-test-"))
  const files = new Selections({ send, maxBytes })
  t.after(async () => {
    await files.close()
    await rm(root, { recursive: true })
  })
  return {
    root,
    files,
    put: async (name, bytes) => {
      const path = join(root, name)
      await writeFile(path, bytes)
      return path
    }
  }
}

const stage = (files, path, release = "") =>
  selection("@stage:" + JSON.stringify({ path, release }), files)

async function response({ name, sizeBytes, mimeType }, body) {
  const hash = createHash("sha256")
  let size = 0
  for await (const chunk of body) {
    hash.update(chunk)
    size += chunk.length
  }
  assert.equal(size, sizeBytes)
  return {
    id: randomUUID(),
    kind: mimeType.startsWith("image/") ? "image" : "file",
    name,
    sizeBytes,
    mimeType,
    sha256: hash.digest("hex"),
    createdAt: new Date(0).toISOString()
  }
}

test("a local selection provides only its handle, name and bounded RGBA pixels to the editor", async (t) => {
  const { files } = await fixture(t)
  const { asset, route, ok } = await stage(files, icon)
  assert.ok(ok)
  assert.equal(route, "@stage")
  assert.deepEqual(Object.keys(asset).toSorted(), ["height", "id", "name", "rgba", "width"])
  assert.equal(asset.name, "codevisor-icon.png")
  assert.equal(asset.width, 256)
  assert.equal(asset.height, 256)
  assert.equal(Buffer.from(asset.rgba, "base64").length, asset.width * asset.height * 4)
  assert.ok(files.valid([asset.id]))
  await assert.rejects(files.upload([asset.id]))
  assert.deepEqual(await stage(files, "", asset.id), { route: "@stage", ok: true })
  assert.ok(!files.valid([asset.id]))
  await files.close()
  await assert.rejects(files.stage(icon))
})

test("retry reads the selected bytes after replacement and only uploads missing receipts", async (t) => {
  const sent = []
  const first = Buffer.alloc(512 * 1024 + 5, 9)
  const second = Buffer.from("before replacement")
  const { files, put } = await fixture(t, async (meta, body) => {
    const receipt = await response(meta, body)
    sent.push(receipt.name)
    if (sent.length === 2) throw new Error("temporary failure")
    const data = meta.name === "one.txt" ? first : second
    assert.equal(receipt.sha256, createHash("sha256").update(data).digest("hex"))
    return receipt
  })
  const a = await files.stage(await put("one.txt", first))
  const b = await files.stage(await put("two.txt", second))
  const ids = [a.id, b.id]
  await put("one.txt", "unrelated")
  await put("two.txt", "after replacement")
  await assert.rejects(files.upload(ids), /temporary failure/)
  const refs = await files.upload(ids)
  assert.deepEqual(await files.upload(ids), refs)
  assert.deepEqual(sent, ["one.txt", "two.txt", "two.txt"])
  assert.deepEqual(
    refs.map((x) => x.name),
    ["one.txt", "two.txt"]
  )
  assert.ok(Object.isFrozen(refs))
  assert.deepEqual(await files.upload([b.id, a.id]), [refs[1], refs[0]])
})

test("an empty text file stays a valid upload with a matching receipt", async (t) => {
  const { files, put } = await fixture(t, response)
  const { asset } = await stage(files, await put("empty.txt", ""))
  const [file] = await files.upload([asset.id])
  assert.equal(file.sizeBytes, 0)
  assert.equal(file.name, "empty.txt")
})

test("serialized stage commands reject malformed, redirected and oversized inputs without exposing paths", async (t) => {
  const { root, files, put } = await fixture(t, response, 7)
  const file = await put("ok.txt", "1234567")
  const redirected = join(root, "symlink")
  if (process.platform !== "win32") await symlink(file, redirected)
  const failed = { route: "@stage", ok: false }
  const invalidName = join(root, "x\ny")
  if (process.platform !== "win32") await writeFile(invalidName, "text")
  for (const path of [
    root,
    redirected,
    resolve(root, "missing"),
    "relative.txt",
    null,
    "",
    8,
    await put("oversized", "12345678"),
    invalidName
  ])
    assert.deepEqual(await stage(files, path), failed)
  const { asset } = await stage(files, file)
  assert.deepEqual(Object.keys(asset).toSorted(), ["id", "name"])
  assert.deepEqual(await stage(files, file, asset.id), failed)
  assert.deepEqual(await selection("@stage:{}", files), failed)
  assert.deepEqual(await selection("@stage:not json", files), failed)
  assert.deepEqual(await selection("@stage:" + "x".repeat(65536), files), failed)
  assert.deepEqual(await stage(undefined, file), failed)
  assert.ok(files.valid([asset.id]))
})

test("a valid filename alone never turns arbitrary bytes into a preview", async (t) => {
  const { files, put } = await fixture(t, response)
  for (const data of ["not an image", "<svg><image href='file:///never'/></svg>", "GIF89a"]) {
    const item = await files.stage(await put("sample.png", data))
    assert.deepEqual(Object.keys(item).toSorted(), ["id", "name"])
  }
})

test("checks selection IDs and the ten file limit before any upload", async (t) => {
  let calls = 0
  const { files, put } = await fixture(t, async (...args) => {
    calls++
    return response(...args)
  })
  const path = await put("sample.txt", "local")
  const ids = []
  for (let i = 0; i < 11; i++) ids.push((await files.stage(path)).id)
  assert.ok(files.valid(ids.slice(0, 10)))
  for (const input of [[], ids, [ids[0], ids[0]], [ids[0], randomUUID()], [path], null, ids[0]]) {
    assert.ok(!files.valid(input))
    await assert.rejects(files.upload(input))
  }
  assert.equal(calls, 0)
  assert.equal((await files.upload(ids.slice(0, 10))).length, 10)
  assert.equal(calls, 10)
})

test("concurrent sends share a valid upload and malformed receipts never enter the cache", async (t) => {
  let calls = 0
  const { files, put } = await fixture(t, async (...args) => {
    calls++
    const receipt = await response(...args)
    return calls === 1 ? { ...receipt, sha256: "0".repeat(64) } : receipt
  })
  const { id } = await files.stage(await put("a.txt", "local"))
  await assert.rejects(files.upload([id]))
  const [first, next] = await Promise.all([files.upload([id]), files.upload([id])])
  assert.deepEqual(first, next)
  assert.equal(calls, 2)
})

test("releasing a selection discards a late receipt", async (t) => {
  const received = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const { files, put } = await fixture(t, async (...args) => {
    const receipt = await response(...args)
    received.resolve()
    await finish.promise
    return receipt
  })
  const { id } = await files.stage(await put("a.txt", "local"))
  const sending = files.upload([id])
  await received.promise
  await files.release(id)
  finish.resolve()
  await assert.rejects(sending)
  assert.ok(!files.valid([id]))
})

test("long upload names retain a safe extension and leave 45 bytes for temporary copies", async (t) => {
  const { files, put } = await fixture(t, response)
  for (const [name, expected] of [
    ["n".repeat(206) + ".txt", "n".repeat(206) + ".txt"],
    ["n".repeat(207) + ".txt", "n".repeat(203) + "….txt"],
    ["n".repeat(200) + "🧑‍💻".repeat(3) + ".txt", "n".repeat(200) + "….txt"],
    ["n".repeat(203) + ".exe" + "x".repeat(40), "n".repeat(203) + ".exe…"]
  ]) {
    const asset = await files.stage(await put(name, "data"))
    assert.equal(asset.name, name)
    const [file] = await files.upload([asset.id])
    assert.equal(file.name, expected)
    assert.ok(Buffer.byteLength(file.name + "." + randomUUID() + ".partial") <= 255)
  }
})
