import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { onTestFinished, test } from "vitest"

import { checkOut, findClang, pinnedBytes, portable, unpackSysroot } from "./blood-linux.ts"

const run = promisify(execFile)

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "codevisor-blood-linux-"))
  onTestFinished(() => rm(made, { recursive: true, force: true }))
  return made
}

async function debianPackage(files: Record<string, string>, links: Record<string, string> = {}) {
  const work = await folder()
  const root = join(work, "root")
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true })
    await writeFile(join(root, path), text)
  }
  for (const [path, target] of Object.entries(links)) await symlink(target, join(root, path))
  await run("tar", ["-cJf", join(work, "data.tar.xz"), "-C", root, "."])
  await run("ar", ["rcS", "package.deb", "data.tar.xz"], { cwd: work })
  const bytes = await readFile(join(work, "package.deb"))
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") }
}

const server = (files: Record<string, Buffer>) => async (url: string) => {
  const bytes = files[url]
  return bytes === undefined
    ? new Response("gone", { status: 404 })
    : new Response(new Uint8Array(bytes))
}

const installClang = (where: string, name: string, version: string) =>
  writeFile(join(where, name), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 })

async function neverAnswering(): Promise<Response> {
  throw new TypeError("fetch failed", { cause: new Error("timeout") })
}

test("a system is made of packages from its own place and from others", async () => {
  const root = join(await folder(), "sysroot")
  const old = await debianPackage(
    { "usr/lib/libold.so.1": "old", "lib/libc.so.6": "c" },
    { "usr/lib/libc.so": "/lib/libc.so.6", "usr/lib/libold.so": "libold.so.1" }
  )
  const newer = await debianPackage({ "usr/lib/libnewer.so": "newer" })
  const pins = {
    source: "http://old.test/pool",
    packages: { x64: { "o/old.deb": old.sha256, "http://new.test/newer.deb": newer.sha256 } }
  }

  await unpackSysroot(root, pins, "x64", {
    download: server({
      "http://old.test/pool/o/old.deb": old.bytes,
      "http://new.test/newer.deb": newer.bytes
    })
  })

  assert.equal(await readFile(join(root, "usr/lib/libnewer.so"), "utf8"), "newer")
  assert.equal(await readlink(join(root, "usr/lib/libc.so")), "../../lib/libc.so.6")
  assert.equal(await readlink(join(root, "usr/lib/libold.so")), "libold.so.1")
})

test("a processor without packages is refused", async () => {
  const pins = { source: "http://old.test", packages: {} }

  await assert.rejects(unpackSysroot(await folder(), pins, "riscv64"), /pinned for riscv64/)
})

test("a file that changed on its server is refused", async () => {
  const download = server({ "http://old.test/a": Buffer.from("changed") })
  const options = { download, pause: async () => {} }

  await assert.rejects(
    pinnedBytes(["http://old.test/a", "http://old.test/b"], "0".repeat(64), options),
    /a doesn't match its pinned SHA-256\nhttp:\/\/old\.test\/b answered 404/
  )
})

test("a server that doesn't answer is asked again, after the other places", async () => {
  const bytes = Buffer.from("library")
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const asked: Array<string> = []
  const download = async (url: string) => {
    asked.push(url)
    if (asked.length < 3) throw new TypeError("fetch failed", { cause: new Error("timeout") })
    return new Response(new Uint8Array(bytes))
  }

  const got = await pinnedBytes(["one", "other"], sha256, { download, pause: async () => {} })

  assert.deepEqual(got, bytes)
  assert.deepEqual(asked, ["one", "other", "one"])
})

test("the reasons are told when nothing answers", async () => {
  await assert.rejects(
    pinnedBytes(["one"], "0", { download: neverAnswering, pause: async () => {} }),
    /fetch failed: timeout/
  )
})

test("the system's own clang is taken, or a newer one with a number when it is too old", async () => {
  const [one, other] = [await folder(), await folder()]
  await installClang(one, "clang-19", "19.1.1")
  await installClang(other, "clang", "18.1.3")

  assert.equal(await findClang(16, `${one}:${other}`), join(other, "clang"))
  assert.equal(await findClang(19, `${one}:${other}`), join(one, "clang-19"))
  await assert.rejects(findClang(20, `${one}:${other}`), /Install clang 20/)
})

test("a build for other machines uses no instructions that only this one has", () => {
  assert.deepEqual(portable("/clang", {}), {
    BLOOD_CC: "/clang",
    BLOOD_NO_RELR: "1",
    BLOOD_CPU: "generic"
  })
  assert.equal(portable("/clang", { BLOOD_CPU: "native" }).BLOOD_CPU, "native")
})

test("sources come at their pinned commit, even when the repository went on", async () => {
  const repository = await folder()
  const git = (...words: ReadonlyArray<string>) =>
    run("git", ["-C", repository, "-c", "user.name=a", "-c", "user.email=a@b.test", ...words])
  await git("init", "--quiet")
  await git("config", "uploadpack.allowReachableSHA1InWant", "true")
  const commitOf = async (text: string) => {
    await writeFile(join(repository, "source.rs"), text)
    await git("add", ".")
    await git("commit", "--quiet", "--message", text)
    return (await git("rev-parse", "HEAD")).stdout.trim()
  }
  const commit = await commitOf("pinned")
  await commitOf("later")

  const checkout = join(await folder(), "sources")
  await checkOut(checkout, { repository: `file://${repository}`, commit })

  assert.equal(await readFile(join(checkout, "source.rs"), "utf8"), "pinned")
})
