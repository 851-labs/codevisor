import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { developmentCloud, macInfoPlist } from "../dev-config.mjs"

test("the worktree launcher discovers only the local development Cloud origin", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "rust-dev-cloud-"))
  t.after(() => rmSync(repo, { force: true, recursive: true }))
  const data = join(repo, "tmp/.codevisor/data")
  mkdirSync(data, { recursive: true })
  const path = join(data, "cloud-endpoints.json")
  assert.equal(developmentCloud(repo), undefined)
  writeFileSync(path, "{")
  assert.equal(developmentCloud(repo), undefined)
  for (const api of [
    "https://cloud.example.test",
    "http://user@127.0.0.1:3000",
    "http://localhost:3000/untrusted",
    "http://localhost.example.test:3000",
    "http://127.0.0.1:3000/?token=invalid"
  ]) {
    writeFileSync(path, JSON.stringify({ api }))
    assert.equal(developmentCloud(repo), undefined)
  }
  for (const api of ["http://localhost:3000", "http://127.0.0.1:18701", "http://[::1]:4000"]) {
    writeFileSync(path, JSON.stringify({ api, realtime: "http://127.0.0.1:5023" }))
    assert.equal(developmentCloud(repo), api)
  }
})

test("the Rust app can browse HTTP development pages without a global transport exception", () => {
  const xml = macInfoPlist(
    "Codevisor Rust Alpha",
    "com.851labs.Codevisor.Rust.Alpha",
    "codevisor-dev-1234567890"
  )
  assert.match(
    xml,
    /<key>NSAppTransportSecurity<\/key><dict><key>NSAllowsArbitraryLoadsInWebContent<\/key><true\/><\/dict>/
  )
  assert.doesNotMatch(xml, /<key>NSAllowsArbitraryLoads<\/key>/)
  assert.match(xml, /<string>codevisor-dev-1234567890<\/string>/)
  assert.doesNotMatch(xml, /<string>codevisor<\/string>/)
})
