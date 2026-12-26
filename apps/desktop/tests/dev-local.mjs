import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { developmentBundle } from "../dev-bundle.mjs"
import { localBuild, localEnvironment, validateLocalOptions } from "../dev-local.mjs"

function checkout(t) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "desktop-local-")))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  return repo
}

test("a prepared server and native addon can be reused beside a running worktree server", (t) => {
  const repo = checkout(t)
  assert.deepEqual(localBuild(repo, "linux", "arm64"), { server: true, net: true, windows: false })
  for (const file of [
    "apps/server/dist/main.js",
    "packages/runner/dist/main.js",
    "packages/net/native/linux-arm64/codevisor_net.node"
  ]) {
    const path = join(repo, file)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, "")
  }
  assert.deepEqual(localBuild(repo, "linux", "arm64"), {
    server: false,
    net: false,
    windows: false
  })
  assert.deepEqual(localBuild(repo, "win32", "x64"), { server: false, net: true, windows: true })
})

test("local startup excludes explicit connection and profile options before building", () => {
  for (const name of ["profile", "welcome", "connect", "server"]) {
    assert.throws(
      () => validateLocalOptions({ "local-server": true, [name]: true }),
      /--local-server/
    )
  }
  validateLocalOptions({ "local-server": true, release: true, "no-build": true })
  validateLocalOptions({ server: "", profile: "." })
})

test("the local profile has its own stable identity with no inherited connection", (t) => {
  const repo = checkout(t)
  const data = join(repo, "tmp/desktop/local-server/client")
  const env = localEnvironment(repo, {
    CODEVISOR_DESKTOP_SERVER: "http://localhost:1",
    CODEVISOR_DESKTOP_DEVELOPMENT_BOOT: "old",
    CODEVISOR_DESKTOP_CLOUD: "https://example.com",
    CODEVISOR_DESKTOP_TOKEN: "token",
    CODEVISOR_DESKTOP_PICK_SERVER: "1",
    CODEVISOR_DESKTOP_CALLBACK: "wrong",
    CODEVISOR_DESKTOP_LOCAL_NODE: "untrusted",
    CODEVISOR_DEV_CLOUD_URL: "http://localhost:2",
    HERDMAN_DATA_DIR: "untrusted",
    codevisor_data_dir: "untrusted",
    CODEVISOR_NET_CA_FILE: "old",
    DISPLAY: ":3"
  })
  assert.deepEqual(env, {
    DISPLAY: ":3",
    CODEVISOR_DESKTOP_DATA: data,
    CODEVISOR_DESKTOP_REPO: repo,
    CODEVISOR_DESKTOP_WORKTREE: repo.split(/[/\\]/).at(-1),
    CODEVISOR_DESKTOP_LOCAL_NODE: realpathSync(process.execPath),
    CODEVISOR_DESKTOP_CALLBACK: developmentBundle(repo, data, "").scheme,
    CODEVISOR_DESKTOP_CLOUD: ""
  })
  assert.deepEqual(localEnvironment(repo, { DISPLAY: ":3" }), env)
  assert.notEqual(
    localEnvironment(checkout(t), {}).CODEVISOR_DESKTOP_CALLBACK,
    env.CODEVISOR_DESKTOP_CALLBACK
  )
})

test("starting a local server does not adopt unmarked data or redirect the desktop profile", (t) => {
  const repo = checkout(t)
  const root = join(repo, "tmp/desktop/local-server")
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, "other"), "original")
  assert.throws(() => localEnvironment(repo, {}))
  assert.equal(readFileSync(join(root, "other"), "utf8"), "original")
  for (const component of [
    "tmp",
    "tmp/desktop",
    "tmp/desktop/local-server",
    "tmp/desktop/local-server/client"
  ]) {
    const tree = checkout(t)
    const redirect = join(tree, component)
    mkdirSync(join(redirect, ".."), { recursive: true })
    symlinkSync(root, redirect, "junction")
    assert.throws(() => localEnvironment(tree, {}))
  }
})
