import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { hash } from "node:crypto"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { bloodRelease, installBlood } from "./install.mjs"

function runner(t) {
  const root = mkdtempSync(join(tmpdir(), "blood runner-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { RUNNER_TEMP: join(root, "temp"), GITHUB_ENV: join(root, "env") }
  mkdirSync(env.RUNNER_TEMP)
  writeFileSync(env.GITHUB_ENV, "PREVIOUS=kept\n")
  return env
}

function archive(t, executable, directories = ["std-store", "share"]) {
  const root = mkdtempSync(join(tmpdir(), "blood-archive-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const directory of directories) mkdirSync(join(root, directory), { recursive: true })
  const file = join(root, executable)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, "fixture", { mode: 0o755 })

  const windows = process.platform === "win32"
  const tar = windows ? join(process.env.SystemRoot, "System32", "tar.exe") : "/usr/bin/tar"
  const env = windows ? { SystemRoot: process.env.SystemRoot } : {}
  const flags = windows ? ["--format=zip", "-cf", "-"] : ["-czf", "-"]
  return execFileSync(tar, [...flags, executable, ...directories], { cwd: root, env })
}

function fixture(env, release, bytes) {
  return {
    env,
    release: { ...release, sha256: hash("sha256", bytes) },
    fetch: async () => new Response(bytes)
  }
}

test("each runner requests its pinned asset and rejects corrupt bytes before extraction", async (t) => {
  const env = runner(t)
  const urls = []
  const fetch = async (...args) => {
    urls.push(args)
    return new Response("not an archive")
  }
  for (const [platform, arch, suffix] of [
    ["darwin", "arm64", "macos-arm64.tar.gz"],
    ["win32", "x64", "windows-x86_64.zip"],
    ["linux", "x64", "linux-x86_64.tar.gz"],
    ["linux", "arm64", "linux-arm64.tar.gz"]
  ]) {
    const version = platform === "darwin" ? "0.0.26" : "0.0.24"
    const base = `https://github.com/anomalyco/blood/releases/download/v${version}/blood-${version}`
    const release = bloodRelease(platform, arch)
    await assert.rejects(installBlood({ env, release, fetch }), /SHA-256 mismatch/)
    assert.deepEqual(urls.shift(), [`${base}-${suffix}`])
  }
  assert.deepEqual(readdirSync(env.RUNNER_TEMP), [])
  assert.equal(readFileSync(env.GITHUB_ENV, "utf8"), "PREVIOUS=kept\n")
})

test("unsupported targets never fall back to another architecture", () => {
  assert.throws(() => bloodRelease("darwin", "x64"), /darwin-x64/)
  assert.throws(() => bloodRelease("win32", "arm64"), /win32-arm64/)
})

test("each installation appends a fresh binary and empty cache for subsequent steps", async (t) => {
  const env = runner(t)
  const unix = fixture(env, bloodRelease("linux", "x64"), archive(t, "blood"))
  const windows = fixture(
    env,
    bloodRelease("win32", "x64"),
    archive(t, "bin/blood.exe", ["share/blood/std-store"])
  )
  const first = await installBlood(unix)
  const second = await installBlood(windows)

  const firstRoot = dirname(first.BLOOD_CACHE_DIR)
  const secondRoot = dirname(second.BLOOD_CACHE_DIR)
  assert.notEqual(firstRoot, secondRoot)
  assert.equal(dirname(firstRoot), env.RUNNER_TEMP)
  assert.equal(dirname(secondRoot), env.RUNNER_TEMP)
  assert.equal(first.BLOOD_BIN, join(firstRoot, "blood"))
  assert.equal(second.BLOOD_BIN, join(secondRoot, "bin", "blood.exe"))
  for (const paths of [first, second]) {
    assert.equal(readFileSync(paths.BLOOD_BIN, "utf8"), "fixture")
    assert.deepEqual(readdirSync(paths.BLOOD_CACHE_DIR), [])
    if (process.platform !== "win32")
      assert.equal(statSync(paths.BLOOD_CACHE_DIR).mode & 0o777, 0o700)
  }
  assert.equal(
    readFileSync(env.GITHUB_ENV, "utf8"),
    "PREVIOUS=kept\n" +
      `BLOOD_BIN=${first.BLOOD_BIN}\nBLOOD_CACHE_DIR=${first.BLOOD_CACHE_DIR}\n` +
      `BLOOD_BIN=${second.BLOOD_BIN}\nBLOOD_CACHE_DIR=${second.BLOOD_CACHE_DIR}\n`
  )
})

test("a nested compiler or missing distribution resources cannot be published", async (t) => {
  const env = runner(t)
  const release = bloodRelease("darwin", "arm64")
  const nested = fixture(env, release, archive(t, "other/blood"))
  const incomplete = fixture(env, release, archive(t, "blood", ["share"]))
  await assert.rejects(installBlood(nested), /Missing Blood executable/)
  await assert.rejects(installBlood(incomplete), /Missing Blood directory: std-store/)
  assert.deepEqual(readdirSync(env.RUNNER_TEMP), [])
  assert.equal(readFileSync(env.GITHUB_ENV, "utf8"), "PREVIOUS=kept\n")
})

async function forbidden() {
  return new Response("private", { status: 403, statusText: "private" })
}

async function interrupted() {
  throw new Error("https://example.invalid/asset?signature=private")
}

test("download failures hide response details and signed redirect URLs", async (t) => {
  const env = runner(t)
  const release = bloodRelease("linux", "arm64")
  await assert.rejects(installBlood({ env, release, fetch: forbidden }), {
    message: "Blood download failed (HTTP 403)"
  })
  await assert.rejects(installBlood({ env, release, fetch: interrupted }), {
    message: "Blood archive download failed"
  })
  assert.deepEqual(readdirSync(env.RUNNER_TEMP), [])
})

test("missing or multiline runner paths fail before downloading", async (t) => {
  const env = runner(t)
  const release = bloodRelease("linux", "x64")
  const fetch = t.mock.fn()
  for (const name of ["RUNNER_TEMP", "GITHUB_ENV"]) {
    for (const value of [undefined, "relative", env[name] + "\nOTHER=value"]) {
      const invalid = { ...env, [name]: value }
      await assert.rejects(installBlood({ env: invalid, release, fetch }), new RegExp(name))
    }
  }
  assert.equal(fetch.mock.callCount(), 0)
})
