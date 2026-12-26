import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { unpack } from "./archive-fixture.mjs"
import { packageDesktop } from "./desktop.mjs"
import { linux, mac, windows } from "./fixtures.mjs"
import { writeZip } from "./zip.mjs"

const targets = {
  "darwin-arm64": ["aarch64-apple-darwin", mac],
  "linux-x64": ["x86_64-unknown-linux-gnu", linux],
  "windows-x64": ["x86_64-pc-windows-msvc", windows]
}

function put(root, name, bytes = "fixture") {
  const path = join(root, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
}

function setup(t, target = "darwin-arm64") {
  const [triple, image] = targets[target]
  const directory = mkdtempSync(join(tmpdir(), "prepared server "))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const root = join(directory, "runtime")
  const win = target === "windows-x64"
  const platform = win ? "win32-x64" : target
  const node = image()
  const addon = image()
  if (win) {
    node.writeUInt16LE(3, 0x78 + 24 + 68)
    addon.writeUInt16LE(0x2022, 0x78 + 22)
    put(root, "runtime/modules/main-EXAMPLE.mjs")
    put(root, "runtime/git/cmd/git.exe", node)
    put(root, "runtime/bun/bun.exe", node)
    put(root, "THIRD-PARTY-NOTICES.txt")
    put(
      root,
      "scripts/windows-links.json",
      JSON.stringify([["node_modules\\@codevisor\\runner", "packages\\runner"]])
    )
  } else {
    if (target.startsWith("darwin")) {
      addon.writeUInt32LE(8, 12)
      put(root, "node_modules/node-pty/prebuilds/" + platform + "/spawn-helper", node)
    } else {
      addon.writeBigUInt64LE(0n, 24)
    }
    put(root, "TARGET", target + "\n")
    put(root, "bin/codevisor-server")
    put(root, "serve.js")
    put(root, "plugins/accounts/plugin-account-check.js")
  }
  const dist = win ? "apps/server/dist/" : ""
  const metadata = { version: "dev", target, buildNumber: 17, sourceRevision: "abc123" }
  put(
    root,
    dist + "main.js",
    win ? 'import "../../../runtime/modules/main-EXAMPLE.mjs"\n' : 'import "./serve.js"'
  )
  put(root, dist + "VERSION", "dev\n")
  put(root, dist + "BUILD.json", JSON.stringify(metadata))
  put(root, "package.json", JSON.stringify({ type: "module" }))
  put(root, "packages/runner/package.json", "{}")
  put(root, "packages/runner/dist/main.js")
  put(root, "packages/agent-runtime/dist/ndjson-worker.js")
  put(root, "packages/files/dist/pdf-preview-worker.js")
  put(root, "packages/terminal/resources/ghostty-vt.wasm")
  put(root, "packages/terminal/resources/GHOSTTY-LICENSE")
  put(root, "packages/net/native/" + platform + "/codevisor_net.node", addon)
  put(
    root,
    "node_modules/node-pty/prebuilds/" + platform + (win ? "/conpty.node" : "/pty.node"),
    addon
  )
  put(root, "node_modules/better-sqlite3/build/Release/better_sqlite3.node", addon)
  put(root, "node_modules/@img/sharp-" + platform + "/lib/sharp-" + platform + ".node", addon)
  put(root, "node_modules/sharp/LICENSE")
  put(root, win ? "runtime/node/node.exe" : "bin/node", node)
  const executable = win ? "codevisor-desktop.exe" : "codevisor-desktop"
  put(directory, executable, image())
  const out = join(directory, "out")
  function build(source = root, dest = out) {
    return packageDesktop([
      "--binary",
      join(directory, executable),
      "--target",
      triple,
      "--server-runtime",
      source,
      "--out",
      dest
    ])
  }
  function link(name, value) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    symlinkSync(value, join(root, name))
  }
  return { root, build, link, metadata, output: join(out, triple), directory }
}

for (const target of Object.keys(targets)) {
  test(
    "packages only the prepared local " + target + " server and a matching desktop",
    async (t) => {
      const { root, build, metadata } = setup(t, target)
      const win = target === "windows-x64"
      for (const file of [
        ".env.local",
        "private.txt",
        "data/server-port.json",
        "config/linear-oauth-client.json",
        "apps/server/dist/config/sentry-oauth-client.json",
        "node_modules/.npmrc",
        "plugins/github/.env",
        "packages/runner/src/dev.ts"
      ]) {
        put(root, file, "private")
      }
      const [folder, archive] = (await build()).split("\n")
      const files = unpack(readFileSync(archive), true)
      const prefix = target.startsWith("darwin")
        ? "Codevisor Rust Alpha.app/Contents/Resources/"
        : "Codevisor Rust Alpha/"
      const marker = prefix + "CodevisorServer/runtime.json"
      assert.deepEqual(JSON.parse(files.get(marker).bytes), { schema: 1, ...metadata })
      const path = prefix + "CodevisorServer/" + target + "/"
      const file = (name) => files.get(path + name)
      assert.equal(file(win ? "runtime/node/node.exe" : "bin/node").mode, 0o100755)
      assert.equal(file(win ? "apps/server/dist/main.js" : "main.js").mode, 0o100644)
      assert.equal(file("node_modules/sharp/LICENSE").bytes.toString(), "fixture")
      assert.ok(file("packages/terminal/resources/GHOSTTY-LICENSE"))
      if (win) {
        assert.ok(file("runtime/modules/main-EXAMPLE.mjs"))
        assert.ok(file("node_modules/@codevisor/runner/dist/main.js"))
        assert.ok(file("THIRD-PARTY-NOTICES.txt"))
      } else {
        assert.equal(file("bin/codevisor-server").mode, 0o100755)
        assert.ok(file("plugins/accounts/plugin-account-check.js"))
      }
      if (target.startsWith("darwin"))
        assert.equal(
          file("node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper").mode,
          0o100755
        )
      for (const [name, record] of files) {
        assert.notEqual(record.bytes.toString(), "private", name)
        assert.deepEqual(readFileSync(join(folder, "..", name)), record.bytes)
      }
    }
  )
}

test(
  "Unix package keeps relocatable internal workspace and executable links",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root, link, build, directory } = setup(t, "linux-x64")
    link("node_modules/@codevisor/runner", "../../packages/runner")
    link("node_modules/.bin/run", "../@codevisor/runner/dist/main.js")
    const [folder, zip] = (await build()).split("\n")
    const prefix = "CodevisorServer/linux-x64/"
    const files = unpack(readFileSync(zip), true)
    const name = prefix + "node_modules/@codevisor/runner"
    assert.equal(readlinkSync(join(folder, name)), "../../packages/runner")
    assert.equal(readFileSync(join(folder, prefix, "node_modules/.bin/run"), "utf8"), "fixture")
    const entry = files.get("Codevisor Rust Alpha/" + name)
    assert.equal(entry.mode, 0o120777)
    assert.equal(entry.bytes.toString(), "../../packages/runner")
    const second = (await build(root, join(directory, "more"))).split("\n")[1]
    assert.deepEqual(readFileSync(second), readFileSync(zip))
  }
)

test("rejects stale and invalid runtime identities without leaving a partially staged app", async (t) => {
  for (const [name, bytes] of [
    ["TARGET", "linux-x64"],
    ["VERSION", "2.0"],
    ["BUILD.json", '{"version":"dev","target":"darwin-arm64"}'],
    ["bin/node", mac(0x01000007)],
    ["packages/net/native/darwin-arm64/codevisor_net.node", linux()],
    ["main.js", ""],
    ["packages/runner/dist/main.js", ""],
    ["apps/server/src/index.ts", "source"]
  ]) {
    const { root, build, output } = setup(t)
    put(root, name, bytes)
    await assert.rejects(build(), /server|runtime|architecture|Mach-O/i, name)
    assert.equal(existsSync(output), false)
  }
})

test("rejects nested output, hostile Windows workspace mappings and invalid archive sizes", async (t) => {
  const { root, build, output, directory } = setup(t, "windows-x64")
  await assert.rejects(build(root, join(root, "apps", "more")), /inside|overlap/)
  for (const names of [
    ["node_modules\\@codevisor\\runner", "..\\runner"],
    ["node_modules\\@codevisor\\..", "packages\\runner"],
    ["node_modules\\@codevisor\\.", "packages\\runner"],
    ["node_modules\\@codevisor\\runner.", "packages\\runner"],
    ["../outside", "packages\\runner"],
    ["node_modules\\@codevisor\\runner", "runtime"]
  ]) {
    put(root, "scripts/windows-links.json", JSON.stringify([names]))
    await assert.rejects(build(), /link/)
    assert.equal(existsSync(output), false)
  }
  put(
    root,
    "scripts/windows-links.json",
    JSON.stringify([
      ["node_modules/@codevisor/runner", "packages/runner"],
      ["node_modules/@codevisor/RUNNER", "packages/runner"]
    ])
  )
  await assert.rejects(build(), /link/)
  assert.equal(existsSync(output), false)
  await assert.rejects(
    writeZip(join(directory, "huge.zip"), Array.from({ length: 65535 })),
    /ZIP32/
  )
  await assert.rejects(
    writeZip(join(directory, "long.zip"), [{ name: "x".repeat(65536) }]),
    /ZIP32/
  )
})

test(
  "rejects links outside the runtime and links with no bundled target",
  { skip: process.platform === "win32" },
  async (t) => {
    for (const [name, path] of [
      ["runtime-link", "."],
      ["node_modules/@codevisor/runner", "../../../outside"],
      ["node_modules/.bin/read", "../missing"],
      ["node_modules/.bin/link", "../.bin/link"],
      ["node_modules/@codevisor/runner", "/packages/runner"],
      ["node_modules/@codevisor/runner", "../../private"]
    ]) {
      const { root, build, output, link } = setup(t)
      put(root, "private/package.json")
      link(name, path)
      await assert.rejects(build(), /link/i)
      assert.equal(existsSync(output), false)
    }
  }
)
