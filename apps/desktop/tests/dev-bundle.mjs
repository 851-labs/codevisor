import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { test } from "node:test"

import { alpha, defaultProfile, developmentBundle } from "../dev-bundle.mjs"
import { macInfoPlist } from "../dev-config.mjs"

const repo = "/worktrees/alpha"

test("the default macOS profile retains its existing directory, app and worktree callback", () => {
  const id = createHash("sha256").update(repo).digest("hex").slice(0, 12)
  const profile = join(repo, "tmp/desktop", id)
  assert.equal(defaultProfile(repo), profile)
  const bundle = developmentBundle(repo, profile)
  assert.equal(bundle.name, "Codevisor Rust (alpha)")
  assert.equal(bundle.identifier, "com.851labs.Codevisor.Rust.Development." + id)
  assert.equal(bundle.scheme, "codevisor-dev-a0b11d4aa5")
  assert.deepEqual(bundle.launch, { profile: null, cloud: "" })
})

test("each custom profile gets a stable bundle and worktree-specific callback", () => {
  const profile = "/profiles/one"
  const first = developmentBundle(repo, profile, "http://localhost:8081")
  const other = developmentBundle(repo, "/profiles/two")
  const original = developmentBundle(repo, defaultProfile(repo))
  for (const key of ["name", "identifier", "scheme"]) {
    const values = [first, other, original, alpha].map((bundle) => bundle[key])
    assert.equal(new Set(values).size, values.length)
    assert.equal(first[key], developmentBundle(repo, profile)[key])
  }
  assert.notEqual(first.scheme, developmentBundle("/worktrees/beta", profile).scheme)
  assert.match(first.scheme, /^codevisor-dev-[0-9a-f]{10}$/)
  assert.deepEqual(first.launch, { profile, cloud: "http://localhost:8081" })
  const plist = macInfoPlist(first.name, first.identifier, first.scheme)
  assert.ok(plist.includes("<string>" + first.scheme + "</string>"))
  assert.doesNotMatch(plist, /profiles|localhost|worktrees/)
})

test("reopening a bundle only restores explicit loopback origins without credentials or paths", () => {
  const profile = defaultProfile(repo)
  for (const cloud of ["http://127.0.0.1:1", "http://localhost:4000", "http://[::1]:65535"]) {
    assert.equal(developmentBundle(repo, profile, cloud + "/").launch.cloud, cloud)
  }

  for (const cloud of [
    "https://cloud.codevisor.dev",
    "http://localhost",
    "http://localhost:0",
    "http://localhost:65536",
    "http://localhost.example:4000",
    "http://user@localhost:4000",
    "http://localhost:4000/?key=fixture",
    "http://localhost:4000/#fixture",
    "http://127.1:4000",
    "http://localhost:4000/path/..",
    "invalid"
  ]) {
    assert.deepEqual(developmentBundle(repo, profile, cloud).launch, { profile: null, cloud: "" })
  }
})
