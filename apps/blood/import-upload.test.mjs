import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buffer } from "node:stream/consumers"
import { describe, test } from "node:test"

import { importSources } from "./import-sources.mjs"
import { importUpload } from "./import-upload.mjs"
import { fetch as localFetch } from "./mac/loopback.mjs"
import { canImportFolders } from "./recycle.mjs"

test("packaged PUT admits only canonical keepBoth file URLs before checking cancellation", async () => {
  const options = { method: "PUT", redirect: "error", signal: AbortSignal.abort() }
  const base = "http://127.0.0.1:1234/v1/fs/file?"
  const path = "path=%2Frepo%2Fa+b%26c"
  const conflict = "conflict=keepBoth"
  const url = base + path + "&" + conflict
  await assert.rejects(localFetch(url, options), { name: "AbortError" })

  for (const invalid of [
    new URL(url),
    base + path,
    base + conflict + "&" + path,
    url + "&" + conflict,
    url + "&" + path,
    url + "#",
    url.replace("keepBoth", "replace"),
    url.replace("+", "%20"),
    url.replace("%2F", "/"),
    url.replace("fs/file", "other/../fs/file"),
    ...["/", "relative", "/a//b", "/a/../b", "/a/", "/a\\b", "/a\n", "/a\u202e", "/.Git/x"].map(
      (target) => base + new URLSearchParams({ path: target, conflict: "keepBoth" })
    )
  ])
    await assert.rejects(localFetch(invalid, options), /Unsupported local request/)
})

async function fixture(t, bytes = Buffer.from("abc")) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "blood-upload-"))
  const directory = join(root, "target")
  await mkdir(directory)
  const source = join(root, "source")
  await writeFile(source, bytes)
  const handle = await open(source, "r")
  t.after(async () => {
    await handle.close()
    await rm(root, { recursive: true, force: true })
  })

  const stop = new AbortController()
  const machine = t.mock.fn(async () => {})
  const verify = t.mock.fn(async () => true)
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected request")
  })
  const upload = importUpload({ port: 1234 }, stop, machine)
  const path = join(directory, "item.tar.gz")
  const file = { path, handle, size: bytes.length, verify }
  const folder = { path, size: 0, verify }
  return { root, directory, source, file, folder, upload, stop, machine, fetch }
}

function receipt(path, status = 201) {
  return Response.json({ path }, { status })
}

describe("Streaming to a verified destination", { skip: !canImportFolders }, () => {
  test("the volume determines whether a numbered copy with different casing already exists", async (t) => {
    const { file, upload, fetch, directory } = await fixture(t)
    const upper = join(directory, "ITEM.TAR.GZ")
    const numbered = join(directory, "ITEM.TAR 2.GZ")
    const result = join(directory, "item.tar 2.gz")
    await writeFile(upper, "old")
    await writeFile(numbered, "abc")
    const folded = await realpath(result).then(
      () => true,
      () => false
    )
    fetch.mock.mockImplementation(async (url, { method, body }) => {
      if (method === "GET") return new Response(await readFile(result))
      const data = await buffer(body)
      if (!folded) await writeFile(result, data, { flag: "wx" })
      return receipt(result)
    })
    if (folded) await assert.rejects(upload(file))
    else assert.equal(await upload(file), result)
    assert.equal(await readFile(upper, "utf8"), "old")
    assert.equal(await readFile(numbered, "utf8"), "abc")
  })

  test("verification has its own deadline after a slow successful upload", async (t) => {
    const { file, upload, fetch } = await fixture(t)
    const uploadLimit = new AbortController()
    const checkLimit = new AbortController()
    const timer = t.mock.method(AbortSignal, "timeout", () => checkLimit.signal)
    timer.mock.mockImplementationOnce(() => uploadLimit.signal)
    fetch.mock.mockImplementation(async (url, { method, body, signal }) => {
      if (method === "GET") {
        uploadLimit.abort()
        assert.equal(signal.aborted, false)
        return new Response(await readFile(file.path))
      }
      await writeFile(file.path, await buffer(body), { flag: "wx" })
      return receipt(file.path)
    })
    assert.equal(await upload(file), file.path)
    assert.equal(timer.mock.callCount(), 2)
  })

  test("folder creation accepts a fresh numbered folder with the extension intact", async (t) => {
    const { folder, upload, machine, fetch } = await fixture(t)
    await mkdir(folder.path)
    const result = folder.path + " 2"
    fetch.mock.mockImplementation(async () => {
      await mkdir(result)
      return receipt(result)
    })
    assert.equal(await upload(folder), result)
    const [[url, request]] = fetch.mock.calls.map((call) => call.arguments)
    assert.equal(url, "http://127.0.0.1:1234/v1/fs/mkdir")
    assert.equal(request.method, "POST")
    assert.equal(request.redirect, "error")
    assert.equal(request.headers["Content-Type"], "application/json")
    assert.deepEqual(JSON.parse(request.body), { path: folder.path, conflict: "keepBoth" })
    assert.equal(machine.mock.callCount(), 2)
    assert.equal(folder.verify.mock.callCount(), 2)
  })

  test("invalid paths, sizes and handles never dispatch", async (t) => {
    const { file, folder, upload, fetch, directory } = await fixture(t)
    for (const path of [
      "/",
      "x",
      undefined,
      directory + "/",
      directory + "//x",
      directory + "/../x",
      ...[".Git", ".git/config", "a\\b", "a\n", "\ud800", "\u202e", "a\u2028"].map((name) =>
        join(directory, name)
      )
    ])
      await assert.rejects(upload({ ...folder, path }))
    for (const size of [-1, 0, 2, 4, 1.5, undefined, 500 * 1024 * 1024 + 1])
      await assert.rejects(upload({ ...file, size }))
    await assert.rejects(upload({ ...file, handle: null }))
    await assert.rejects(upload({ ...folder, size: 1 }))
    assert.equal(fetch.mock.callCount(), 0)
  })

  test("machine, selection and cancellation gates prevent dispatch and hide private errors", async (t) => {
    const { upload, file, machine, stop, fetch } = await fixture(t)
    const fail = async () => {
      throw new Error(file.path)
    }
    machine.mock.mockImplementationOnce(fail)
    await assert.rejects(upload(file), { message: "Import failed" })
    for (const verify of [undefined, fail, async () => 1, async () => false, async () => {}])
      await assert.rejects(upload({ ...file, verify }), { message: "Import failed" })
    await assert.rejects(
      upload({
        ...file,
        verify: async () => {
          stop.abort()
          return true
        }
      })
    )
    await assert.rejects(upload(file))
    assert.equal(fetch.mock.callCount(), 0)
    assert.equal((await file.handle.stat()).size, 3)
  })

  test("PUT streams exact binary data from offset zero and checks the returned copy", async (t) => {
    const bytes = Buffer.alloc(190123, "☕\0x")
    const { directory, file, upload, fetch, machine } = await fixture(t, bytes)
    file.path = join(directory, "a &+?#雪.tar.gz")
    const result = join(directory, "a &+?#雪.tar 2.gz")
    await writeFile(file.path, "previous")
    await file.handle.read(Buffer.alloc(1))
    let sent
    fetch.mock.mockImplementation(async (url, options) => {
      if (options.method === "GET") return new Response(await readFile(result))
      sent = await buffer(options.body)
      await writeFile(result, sent)
      return receipt(result)
    })

    assert.equal(await upload(file), result)
    assert.deepEqual(sent, bytes)
    const [put, get] = fetch.mock.calls.map((call) => call.arguments)
    const prefix = "http://127.0.0.1:1234/v1/fs/file?path="
    const encoded =
      new URLSearchParams({ path: directory }).toString().slice(5) +
      "%2Fa+%26%2B%3F%23%E9%9B%AA.tar"
    assert.equal(put[0], prefix + encoded + ".gz&conflict=keepBoth")
    assert.equal(get[0], prefix + encoded + "+2.gz")
    assert.equal(put[1].method, "PUT")
    assert.equal(put[1].duplex, "half")
    assert.equal(put[1].headers["Content-Length"], String(bytes.length))
    assert.equal(put[1].headers["Content-Type"], "application/octet-stream")
    for (const [, request] of [put, get]) {
      assert.equal(request.redirect, "error")
      assert.ok(request.signal instanceof AbortSignal)
    }
    assert.equal(file.verify.mock.callCount(), 2)
    assert.equal(machine.mock.callCount(), 2)
    assert.deepEqual(await file.handle.readFile(), bytes.subarray(1))
  })

  test("empty dotfiles support the highest permitted copy number", async (t) => {
    const { directory, file, upload, fetch } = await fixture(t, Buffer.alloc(0))
    file.path = join(directory, ".env")
    const result = file.path + " 10000"
    fetch.mock.mockImplementation(async (url, options) => {
      if (options.method === "GET") return new Response("")
      await writeFile(result, await buffer(options.body))
      return receipt(result)
    })
    assert.equal(await upload(file), result)
  })

  test("short, excess, corrupt or redirected readback cannot confirm a write", async (t) => {
    const { directory, file, upload, fetch } = await fixture(t)
    const replies = [
      new Response("ab"),
      new Response("abcd"),
      new Response("xyz"),
      new Response("abc", { status: 206 }),
      new Response("abc", { headers: { "Content-Length": "4" } }),
      new Response("abc", { headers: { "Content-Range": "bytes 0-2/5" } }),
      Response.redirect("http://127.0.0.1:1234/")
    ]
    for (const [index, reply] of replies.entries()) {
      const path = join(directory, String(index))
      fetch.mock.mockImplementation(async (url, options) => {
        if (options.method === "GET") return reply
        await writeFile(path, await buffer(options.body))
        return receipt(path)
      })
      await assert.rejects(upload({ ...file, path }), { message: "Import failed" })
      assert.equal(fetch.mock.calls.at(-1).arguments[1].method, "GET")
    }
  })

  test("early 201, source revision changes and interrupted reads never confirm or close the handle", async (t) => {
    const { directory, file, source, upload, fetch, stop } = await fixture(t, Buffer.alloc(200000))
    for (const mode of ["early", "changed", "cancelled"]) {
      const path = join(directory, mode)
      fetch.mock.mockImplementation(async (url, { body }) => {
        if (mode !== "early") {
          await body.next()
          if (mode === "changed") await writeFile(source, Buffer.alloc(file.size, 1))
          else stop.abort()
          await buffer(body)
        }
        await writeFile(path, Buffer.alloc(file.size))
        return receipt(path)
      })
      await assert.rejects(upload({ ...file, path }))
      assert.equal((await file.handle.stat()).size, file.size)
    }
    assert.equal(fetch.mock.callCount(), 3)
  })

  test("a receipt cannot reuse an existing file or folder, even with matching bytes", async (t) => {
    const { file, folder, upload, fetch } = await fixture(t)
    await writeFile(file.path, "abc")
    await mkdir(folder.path + " 2")
    fetch.mock.mockImplementation(async (url, { method, body }) => {
      if (method === "POST") return receipt(folder.path + " 2")
      if (method === "GET") return new Response("abc")
      await buffer(body)
      return receipt(file.path)
    })
    await assert.rejects(upload(folder))
    await assert.rejects(upload(file))
    assert.equal(fetch.mock.callCount(), 2)
  })

  test("only a bounded, strict 201 receipt for the requested folder or its canonical copies passes", async (t) => {
    const { folder, upload, fetch, root } = await fixture(t)
    const { path } = folder
    for (const invalid of [
      path + " 1",
      path + " 02",
      path + " 10001",
      path + " 2.gz",
      path + "/child",
      join(root, "other")
    ]) {
      fetch.mock.mockImplementationOnce(async () => {
        await mkdir(invalid, { recursive: true })
        return receipt(invalid)
      })
      await assert.rejects(upload(folder))
    }
    const replies = [
      (target) => receipt(target, 200),
      (target) => receipt(target, 202),
      (target) => receipt(target, 302),
      (target) => receipt(target, 409),
      (target) => Response.json({ path: target, extra: true }, { status: 201 }),
      (target) =>
        new Response(" ".repeat(65536) + JSON.stringify({ path: target }), { status: 201 }),
      () => new Response("{", { status: 201 }),
      (target) =>
        new Response(
          Buffer.concat([
            Buffer.from('{"path":"' + target.slice(0, -1)),
            Buffer.from([255]),
            Buffer.from('"}')
          ]),
          { status: 201 }
        )
    ]
    for (const [index, reply] of replies.entries()) {
      const target = join(root, String(index) + "�")
      fetch.mock.mockImplementationOnce(async () => {
        await mkdir(target)
        return reply(target)
      })
      await assert.rejects(upload({ ...folder, path: target }))
    }
  })

  test("linked ancestors, swapped parents and linked receipts fail closed", async (t) => {
    const { root, directory, folder, upload, fetch } = await fixture(t)
    const link = join(root, "alias")
    await symlink(directory, link)
    await assert.rejects(upload({ ...folder, path: join(link, "entry") }))
    assert.equal(fetch.mock.callCount(), 0)
    fetch.mock.mockImplementationOnce(async () => {
      await symlink(root, folder.path)
      return receipt(folder.path)
    })
    await assert.rejects(upload(folder))
    const target = folder.path + " 3"
    fetch.mock.mockImplementationOnce(async () => {
      await rename(directory, join(root, "old"))
      await mkdir(target, { recursive: true })
      return receipt(target)
    })
    await assert.rejects(upload({ ...folder, path: target }))
  })

  test("successful writes still require a live machine, current selection and stable result", async (t) => {
    const { directory, folder, upload, machine, stop, fetch } = await fixture(t)
    for (const mode of ["machine", "selection", "swap", "abort"]) {
      const path = join(directory, mode)
      fetch.mock.mockImplementationOnce(async () => {
        await mkdir(path)
        if (mode === "machine")
          machine.mock.mockImplementationOnce(async () => {
            throw new Error(path)
          })
        else
          folder.verify.mock.mockImplementationOnce(async () => {
            if (mode === "swap") {
              await rename(path, path + "-old")
              await mkdir(path)
            }
            if (mode === "abort") stop.abort()
            return mode !== "selection"
          })
        return receipt(path)
      })
      await assert.rejects(upload({ ...folder, path }), { message: "Import failed" })
    }
    assert.equal(fetch.mock.callCount(), 4)
  })

  test("a preexisting symlink at the requested leaf blocks the write", async (t) => {
    const { source, file, upload, fetch } = await fixture(t)
    await symlink(source, file.path)
    await assert.rejects(upload(file))
    assert.equal(fetch.mock.callCount(), 0)
  })

  test("the machine check after the write cannot substitute a different folder", async (t) => {
    const { folder, upload, machine, fetch } = await fixture(t)
    fetch.mock.mockImplementationOnce(async () => {
      await mkdir(folder.path)
      machine.mock.mockImplementationOnce(async () => {
        await rename(folder.path, folder.path + "-old")
        await mkdir(folder.path)
      })
      return receipt(folder.path)
    })
    await assert.rejects(upload(folder))
  })

  test("missing, linked or incorrectly typed file results never reach readback", async (t) => {
    const { directory, source, file, upload, fetch } = await fixture(t)
    const cases = [
      async () => {},
      (path) => mkdir(path),
      (path) => symlink(source, path),
      (path) => writeFile(path, "abcd")
    ]
    for (const [index, create] of cases.entries()) {
      const path = join(directory, String(index))
      fetch.mock.mockImplementationOnce(async (url, { body }) => {
        await buffer(body)
        await create(path)
        return receipt(path)
      })
      await assert.rejects(upload({ ...file, path }))
    }
    assert.equal(fetch.mock.callCount(), cases.length)
  })

  test("changed source size after preflight prevents sending any bytes", async (t) => {
    const { file, upload, fetch, source } = await fixture(t)
    file.verify.mock.mockImplementationOnce(async () => {
      await writeFile(source, "longer")
      return true
    })
    await assert.rejects(upload(file))
    assert.equal(fetch.mock.callCount(), 0)
  })

  test("a caller can reuse the selection handle and the returned folder for a nested import", async (t) => {
    const { root, directory, upload, fetch } = await fixture(t)
    const tree = join(root, "tree")
    await mkdir(tree)
    await writeFile(join(tree, "notes.txt"), "line one\nline two")
    await mkdir(join(directory, "tree"))
    const plan = await importSources([tree], directory)
    const verify = (index) => async () => {
      await plan.verify(index)
      return true
    }
    fetch.mock.mockImplementation(async (url, { method, body }) => {
      if (method === "POST") {
        const result = JSON.parse(body).path + " 2"
        await mkdir(result)
        return receipt(result)
      }
      const path = new URL(url).searchParams.get("path")
      if (method === "GET") {
        const bytes = await readFile(path)
        return new Response(bytes, { headers: { "Content-Length": String(bytes.length) } })
      }
      await writeFile(path, await buffer(body), { flag: "wx" })
      return receipt(path)
    })

    const [folder, file] = plan.entries
    const parent = await upload({
      path: join(directory, folder.name),
      verify: verify(folder.index)
    })
    const handle = await plan.open(file.index)
    try {
      const path = join(parent, file.name)
      const result = await upload({ path, handle, size: file.size, verify: verify(file.index) })
      assert.equal(result, join(directory, "tree 2", "notes.txt"))
      assert.deepEqual(await readFile(result), await handle.readFile())
    } finally {
      await handle.close()
    }
  })
})
