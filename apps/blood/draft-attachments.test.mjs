import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"

import { draftAttachments } from "./draft-attachments.mjs"
import { parseProfile } from "./local-profile.mjs"
import { Selections } from "./staging.mjs"

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "blood-draft-")))
  const home = join(root, "home")
  fs.mkdirSync(home, { mode: 0o700 })
  const app = join(home, "Library", "Application Support", "Codevisor Blood")
  const folder = join(app, "Draft Attachments")
  const sessions = []

  function session(options) {
    const files = new Selections(options)
    sessions.push(files)
    return { files, drafts: draftAttachments(home, files) }
  }

  t.after(async () => {
    for (const files of sessions) await files.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  const { files, drafts } = session()
  function stage(name = "draft.txt", bytes = "original") {
    const path = join(root, name)
    fs.writeFileSync(path, bytes, { mode: 0o600 })
    return files.stage(path)
  }

  function blobs() {
    return fs.readdirSync(folder).map((name) => join(folder, name))
  }

  return { root, home, app, folder, files, drafts, session, stage, blobs }
}

async function document({ stage, drafts, blobs }) {
  const { id } = await stage()
  const refs = await drafts.stash([id])
  const [path] = blobs()
  return { refs, path, id }
}

function mode(path) {
  return fs.lstatSync(path).mode & 0o7777
}

describe("local composer attachments", { skip: process.platform === "win32" }, () => {
  test("profile round trips restore staged bytes, original names and pixels under fresh IDs", async (t) => {
    const { root, home, files, stage, drafts, session } = fixture(t)
    const name = "a".repeat(215) + ".md"
    const bytes = Buffer.alloc(512 * 1024 + 7, 13)
    const doc = await stage(name, bytes)
    const picture = await files.stagePng(pixel)
    const empty = await stage("empty.txt", "")
    const ids = [doc.id, picture.id, empty.id]
    fs.writeFileSync(join(root, name), "new contents")

    const refs = await drafts.stash(ids)
    assert.ok(Object.isFrozen(refs))
    assert.ok(refs.every(Object.isFrozen))
    const json = JSON.stringify({ refs })
    for (const value of [...ids, home, root, picture.rgba]) assert.ok(!json.includes(value))
    await files.close()

    const uploads = []
    const next = session({
      async send(meta, chunks) {
        const data = []
        for await (const chunk of chunks) {
          assert.ok(chunk.length <= 256 * 1024)
          data.push(chunk)
        }
        const body = Buffer.concat(data)
        uploads.push(body)
        return {
          ...meta,
          id: randomUUID(),
          createdAt: new Date(0).toISOString(),
          kind: "file",
          sha256: createHash("sha256").update(body).digest("hex")
        }
      }
    })
    const saved = parseProfile(json, "synthetic draft").refs
    const assets = await next.drafts.restore(saved)
    const restored = assets.map((asset) => asset.id)
    assert.ok(next.files.valid(restored))
    assert.ok(restored.every((id) => !ids.includes(id)))
    assert.deepEqual(
      assets,
      [doc, picture, empty].map((asset, i) => ({ ...asset, id: restored[i] }))
    )
    assert.deepEqual(await next.files.original(restored[1]), pixel)

    const again = await next.drafts.restore(saved)
    assert.ok(again.every((asset) => !restored.includes(asset.id)))
    await next.drafts.remove(saved)
    assert.deepEqual(await next.drafts.restore(saved), [])
    const uploaded = await next.files.upload([restored[0], restored[2]])
    assert.equal(uploaded[0].name, "a".repeat(204) + "….md")
    assert.equal(uploaded[0].mimeType, "text/markdown")
    assert.deepEqual(uploads, [bytes, Buffer.alloc(0)])
    assert.equal(fs.readFileSync(join(root, name), "utf8"), "new contents")
  })

  test("concurrent saves isolate identical files and cleanup leaves adjacent data alone", async (t) => {
    const { stage, drafts, blobs, app, folder, root } = fixture(t)
    const { id } = await stage()
    const [a, b] = await Promise.all([drafts.stash([id]), drafts.stash([id])])
    assert.notEqual(a[0].key, b[0].key)
    assert.equal(mode(app), 0o700)
    assert.equal(mode(folder), 0o700)
    assert.equal(blobs().length, 2)
    for (const path of blobs()) {
      assert.equal(mode(path), 0o600)
      assert.equal(fs.lstatSync(path).nlink, 1)
      assert.equal(fs.readFileSync(path, "utf8"), "original")
    }
    const other = join(folder, "unrelated.blob")
    fs.writeFileSync(other, "other")
    await drafts.remove(a)
    await drafts.remove(a)
    assert.equal((await drafts.restore(b)).length, 1)
    await drafts.remove(b)
    assert.deepEqual(blobs(), [other])
    assert.equal(fs.readFileSync(join(root, "draft.txt"), "utf8"), "original")
  })

  test("empty and invalid requests create nothing and over-limit lists perform no work", async (t) => {
    const { home, drafts, stage, files, blobs } = fixture(t)
    const { id } = await stage()
    assert.deepEqual(await drafts.stash([]), [])
    for (const bad of [null, id, [id, id], [id, randomUUID()], Array(11).fill(id)]) {
      await assert.rejects(drafts.stash(bad))
      assert.deepEqual(await drafts.restore(bad), [])
      await drafts.remove(bad)
    }
    assert.deepEqual(fs.readdirSync(home), [])
    const [ref] = await drafts.stash([id])
    await files.release(id)
    await assert.rejects(drafts.stash([id]))
    const tooMany = Array(11).fill(ref)
    assert.deepEqual(await drafts.restore(tooMany), [])
    await drafts.remove(tooMany)
    assert.equal(blobs().length, 1)
  })

  test("malformed and edited references cannot read, rename or remove a valid blob", async (t) => {
    const f = fixture(t)
    const {
      refs: [ref],
      path
    } = await document(f)
    const zero = "0".repeat(64)
    const changes = [
      { name: "different.txt" },
      { name: "../draft.txt" },
      { name: "x\\y" },
      { name: "." },
      { name: "a\nb" },
      { name: "界".repeat(86) },
      { key: "../outside" },
      { key: zero },
      { key: [ref.key] },
      { path },
      { sha256: zero },
      { version: zero },
      ...["0", "08", "8.0", 8, "-8", "524288001", ["8"]].map((bytes) => ({ bytes }))
    ]
    for (const change of changes) {
      const bad = [{ ...ref, ...change }]
      assert.deepEqual(await f.drafts.restore(bad), [])
      await f.drafts.remove(bad)
    }
    assert.equal(fs.readFileSync(path, "utf8"), "original")
    const stale = { ...ref, version: zero }
    assert.equal((await f.drafts.restore([null, stale, ref, ref])).length, 1)
    await f.drafts.remove([stale, ref])
    assert.deepEqual(f.blobs(), [])
  })

  test("survivors retain order across missing, corrupt and locally oversized entries", async (t) => {
    const { stage, drafts, session, blobs } = fixture(t)
    const names = ["gone", "one", "edited", "two", "too-large"]
    const ids = []
    for (const name of names) ids.push((await stage(name, name)).id)
    const refs = await drafts.stash(ids)
    for (const path of blobs()) {
      const text = fs.readFileSync(path, "utf8")
      if (text === "gone") fs.unlinkSync(path)
      if (text === "edited") fs.writeFileSync(path, "tamper")
    }
    const next = session({ maxBytes: 3 })
    const assets = await next.drafts.restore(refs)
    assert.deepEqual(
      assets.map(({ name }) => name),
      ["one", "two"]
    )
    await next.drafts.remove(refs)
    assert.deepEqual(
      blobs().map((path) => fs.readFileSync(path, "utf8")),
      ["tamper"]
    )
  })

  test("rollback removes partial and completed copies without touching previous saves", async (t) => {
    const f = fixture(t)
    const { refs, path, id } = await document(f)
    const other = await f.stage("other.txt")
    const draft = f.files.draft.bind(f.files)
    t.mock.method(f.files, "draft", (selection) => {
      const item = draft(selection)
      if (selection === other.id) {
        item.writeTo = async (output) => {
          await output.write(Buffer.from("part"))
          throw new Error("Interrupted")
        }
      }
      return item
    })
    await assert.rejects(f.drafts.stash([id, other.id]), /Interrupted/)
    assert.deepEqual(f.blobs(), [path])
    assert.equal((await f.drafts.restore(refs)).length, 1)
    assert.ok(f.files.valid([id, other.id]))
  })

  test("a replacement during a failed write never gets unlinked by rollback", async (t) => {
    const { stage, drafts, files, blobs } = fixture(t)
    const { id } = await stage()
    const item = files.draft(id)
    t.mock.method(files, "draft", () => ({
      ...item,
      async writeTo(output) {
        await item.writeTo(output)
        const [path] = blobs()
        fs.unlinkSync(path)
        fs.writeFileSync(path, "replaced", { mode: 0o600 })
      }
    }))
    await assert.rejects(drafts.stash([id]))
    assert.equal(fs.readFileSync(blobs()[0], "utf8"), "replaced")
  })

  test("a changed path during restore discards the newly staged handle", async (t) => {
    const f = fixture(t)
    const { path, refs } = await document(f)
    const stage = f.files.stageDraft.bind(f.files)
    let asset
    t.mock.method(f.files, "stageDraft", async (...args) => {
      asset = await stage(...args)
      fs.unlinkSync(path)
      fs.writeFileSync(path, "original", { mode: 0o600 })
      return asset
    })
    assert.deepEqual(await f.drafts.restore(refs), [])
    assert.ok(!f.files.valid([asset.id]))
    const { drafts } = f.session()
    assert.deepEqual(await drafts.restore(refs), [])
    await drafts.remove(refs)
    assert.equal(fs.readFileSync(path, "utf8"), "original")
  })

  test("file links, non-files and enlarged blobs are never restored or removed", async (t) => {
    const f = fixture(t)
    const { path, refs } = await document(f)
    const original = join(f.root, "draft.txt")
    const moved = join(f.root, "moved")
    fs.renameSync(path, moved)
    for (const create of [
      () => fs.symlinkSync(original, path),
      () => fs.linkSync(original, path),
      () => fs.mkdirSync(path),
      () => {
        fs.writeFileSync(path, "", { mode: 0o600 })
        fs.truncateSync(path, 500 * 1024 * 1024 + 1)
      }
    ]) {
      create()
      const before = fs.lstatSync(path)
      assert.deepEqual(await f.drafts.restore(refs), [])
      await f.drafts.remove(refs)
      assert.equal(fs.lstatSync(path).ino, before.ino)
      fs.rmSync(path, { recursive: true })
    }
    assert.equal(fs.readFileSync(original, "utf8"), "original")
    assert.equal(fs.readFileSync(moved, "utf8"), "original")
  })

  test("unsafe permissions and ownership fail closed without repairs", async (t) => {
    const f = fixture(t)
    const { path, refs, id } = await document(f)
    for (const entry of [f.home, join(f.home, "Library"), f.app, f.folder, path]) {
      const previous = mode(entry)
      const unsafe = entry === path || entry === f.app || entry === f.folder ? 0o040 : 0o002
      fs.chmodSync(entry, previous | unsafe)
      assert.deepEqual(await f.drafts.restore(refs), [])
      await f.drafts.remove(refs)
      if (entry !== path) await assert.rejects(f.drafts.stash([id]))
      assert.equal(mode(entry), previous | unsafe)
      fs.chmodSync(entry, previous)
    }
    const foreign = process.geteuid() + 1
    t.mock.method(process, "geteuid", () => foreign)
    await assert.rejects(f.drafts.stash([id]))
    await f.drafts.remove(refs)
    assert.equal(fs.readFileSync(path, "utf8"), "original")
  })

  test("rejects noncanonical homes, checkouts, redirected paths and replaced folders", async (t) => {
    const f = fixture(t)
    const { home, files, drafts, folder } = f
    for (const value of [undefined, "/", "relative", home + "/.", home + "/child/.."])
      assert.throws(() => draftAttachments(value, files))
    const { id, refs, path } = await document(f)
    for (const parent of [f.root, home, folder]) {
      const checkout = join(parent, ".git")
      fs.writeFileSync(checkout, "synthetic")
      await assert.rejects(drafts.stash([id]))
      fs.unlinkSync(checkout)
    }
    for (const dir of [home, join(home, "Library"), f.app, folder]) {
      const moved = dir + "-moved"
      fs.renameSync(dir, moved)
      fs.symlinkSync(moved, dir)
      await assert.rejects(drafts.stash([id]))
      assert.deepEqual(await drafts.restore(refs), [])
      await drafts.remove(refs)
      assert.equal(fs.readFileSync(path, "utf8"), "original")
      fs.unlinkSync(dir)
      fs.mkdirSync(dir, { mode: 0o700 })
      await assert.rejects(drafts.stash([id]))
      assert.deepEqual(fs.readdirSync(dir), [])
      fs.rmdirSync(dir)
      fs.renameSync(moved, dir)
    }
  })

  test("removal rechecks the path after opening the verified file", async (t) => {
    const f = fixture(t)
    const { path, refs } = await document(f)
    const stat = fs.fstatSync
    const replaced = join(f.root, "replaced")
    t.mock.method(fs, "fstatSync", (...args) => {
      const result = stat(...args)
      if (!fs.existsSync(replaced)) {
        fs.renameSync(path, replaced)
        fs.writeFileSync(path, "original", { mode: 0o600 })
      }
      return result
    })
    await f.drafts.remove(refs)
    assert.equal(fs.readFileSync(replaced, "utf8"), "original")
    assert.equal(fs.readFileSync(path, "utf8"), "original")
  })

  test("unexpected bytes are rejected even when the file stats match", async (t) => {
    const f = fixture(t)
    const { path, refs } = await document(f)
    const before = fs.lstatSync(path, { bigint: true })
    fs.writeFileSync(path, "modified")
    const lstat = fs.lstatSync
    const fstat = fs.fstatSync
    t.mock.method(fs, "lstatSync", (entry, options) => {
      if (entry === path) return before
      return lstat(entry, options)
    })
    t.mock.method(fs, "fstatSync", (fd, options) => {
      const result = fstat(fd, options)
      return result.ino === before.ino ? before : result
    })
    assert.deepEqual(await f.drafts.restore(refs), [])
    await f.drafts.remove(refs)
    assert.equal(fs.readFileSync(path, "utf8"), "modified")
  })

  test("short writes finish in bounded blocks and a stalled copy rolls back", async (t) => {
    const { stage, files, drafts, blobs } = fixture(t)
    const data = Buffer.alloc(512 * 1024 + 1, 7)
    const { id } = await stage("blocks.bin", data)
    const item = files.draft(id)
    let stalled = false
    t.mock.method(files, "draft", () => ({
      ...item,
      writeTo(output) {
        return item.writeTo({
          write(chunk, offset, length, position) {
            assert.ok(length <= 256 * 1024)
            if (stalled) return { bytesWritten: 0 }
            return output.write(chunk, offset, Math.min(length, 65535), position)
          }
        })
      }
    }))
    const refs = await drafts.stash([id])
    const [path] = blobs()
    assert.deepEqual(fs.readFileSync(path), data)
    stalled = true
    await assert.rejects(drafts.stash([id]), /Unable to stage/)
    assert.deepEqual(blobs(), [path])
    await drafts.remove(refs)
  })
})
