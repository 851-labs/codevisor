import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { hash } from "node:crypto"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { onTestFinished, test } from "vitest"

import { bloodRelease, clientUse, unpackBlood, unpackZig, zigRelease } from "./blood-release.ts"

const run = promisify(execFile)

async function folder(name: string) {
  const root = await mkdtemp(join(tmpdir(), `codevisor-blood-${name}-`))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

async function archive(executable: string, directories: ReadonlyArray<string> = []) {
  const root = await folder("archive")
  for (const directory of directories) await mkdir(join(root, directory), { recursive: true })
  await mkdir(dirname(join(root, executable)), { recursive: true })
  await writeFile(join(root, executable), "tool", { mode: 0o755 })
  const file = join(await folder("packed"), "packed.tar.gz")
  await run("tar", ["-czf", file, "."], { cwd: root })
  return readFile(file)
}

const refusedDownload = async () => new Response("private", { status: 403 })
const brokenDownload = async () =>
  Promise.reject(new Error("https://example.invalid/?signature=private"))

const pinnedTo = <Release extends { readonly sha256: string }>(
  release: Release,
  bytes: Buffer
) => ({
  ...release,
  sha256: hash("sha256", bytes)
})

const serving = (bytes: Buffer | string) => async () =>
  new Response(new Uint8Array(Buffer.from(bytes)))

test("the Mac client and the server use the same compiler, and other clients the portable one", () => {
  assert.equal(clientUse("darwin"), "mac")
  assert.equal(clientUse("win32"), "portable")
  assert.equal(
    bloodRelease("mac", "darwin", "arm64").url,
    bloodRelease("server", "darwin", "arm64").url
  )
  assert.notEqual(
    bloodRelease("server", "linux", "x64").url,
    bloodRelease("portable", "linux", "x64").url
  )
})

test("Windows x64 server tools use zip releases with Windows executables", () => {
  const compiler = bloodRelease("server", "win32", "x64")
  const zig = zigRelease("win32", "x64")
  assert.ok(compiler.url.endsWith("-windows-x86_64.zip"))
  assert.equal(compiler.executable, "bin/blood.exe")
  assert.ok(zig.url.endsWith(`/zig-x86_64-windows-${zig.version}.zip`))
  assert.equal(zig.executable, `zig-x86_64-windows-${zig.version}/zig.exe`)
})

test("a platform without a pinned archive is refused", () => {
  assert.throws(
    () => bloodRelease("server", "win32", "arm64"),
    /Unsupported Blood platform: win32-arm64/
  )
  assert.throws(() => zigRelease("win32", "arm64"), /Unsupported Zig platform: win32-arm64/)
})

test("a compiler is unpacked only when its checksum matches", async () => {
  const bytes = await archive("blood", ["std-store", "share"])
  const release = bloodRelease("server", "linux", "x64")
  const target = await folder("target")
  const refused = await folder("refused")

  const tool = await unpackBlood(pinnedTo(release, bytes), target, serving(bytes))
  await assert.rejects(
    unpackBlood(release, refused, serving(bytes)),
    /Blood archive SHA-256 mismatch/
  )

  assert.equal(await readFile(tool, "utf8"), "tool")
  assert.deepEqual((await readdir(target)).toSorted(), ["blood", "share", "std-store"])
  assert.deepEqual(await readdir(refused), ["archive"])
})

test("an archive without the compiler's libraries is refused", async () => {
  const bytes = await archive("blood", ["share"])
  const release = pinnedTo(bloodRelease("server", "linux", "x64"), bytes)

  await assert.rejects(
    unpackBlood(release, await folder("incomplete"), serving(bytes)),
    /Missing Blood directory: std-store/
  )
})

test("Zig is unpacked next to its own libraries", async () => {
  const release = zigRelease("linux", "x64")
  const bytes = await archive(release.executable)
  const target = await folder("zig")

  const zig = await unpackZig(pinnedTo(release, bytes), target, serving(bytes))

  assert.equal(zig, join(target, "zig-x86_64-linux-0.16.0", "zig"))
  assert.match(release.url, /^https:\/\/ziglang\.org\/download\/0\.16\.0\/.*\.tar\.xz$/)
})

test("a refused or broken download says so without its address", async () => {
  const release = bloodRelease("server", "linux", "x64")

  await assert.rejects(unpackBlood(release, await folder("refused"), refusedDownload), {
    message: "Blood download failed (HTTP 403)"
  })
  await assert.rejects(unpackBlood(release, await folder("broken"), brokenDownload), {
    message: "Blood archive download failed"
  })
})
