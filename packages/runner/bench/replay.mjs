import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"

import { titleProxy } from "./title-proxy.mjs"

const buildReplay = (kit) => {
  const target = resolve(import.meta.dirname, "../tmp/kit-replay")
  const manifest = join(target, "Cargo.toml")
  mkdirSync(target, { recursive: true })
  copyFileSync(resolve(kit, "Cargo.lock"), join(target, "Cargo.lock"))
  writeFileSync(
    manifest,
    `[workspace]
[package]
name = "codevisor-replay"
version = "0.0.0"
edition = "2024"
publish = false
[[bin]]
name = "codevisor-replay"
path = ${JSON.stringify(join(import.meta.dirname, "replay.rs"))}
[dependencies]
harness-bench-replay = { path = ${JSON.stringify(resolve(kit, "crates/replay"))} }
`
  )
  execFileSync(
    "cargo",
    ["build", "--release", "--manifest-path", manifest, "--target-dir", target],
    { stdio: "inherit" }
  )
  return join(target, "release", "codevisor-replay")
}

const withReplay = async (executable, sessions, turns, run) => {
  const home = mkdtempSync(join(tmpdir(), "codevisor-replay-"))
  const cwd = join(home, "workspace")
  const child = spawn(executable, [String(sessions), String(turns)], {
    stdio: ["pipe", "pipe", "inherit"]
  })
  const closed = once(child, "close")
  let proxy
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  try {
    const { value: url } = await lines.next()
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/v1$/)
    mkdirSync(cwd)
    proxy = await titleProxy(url, sessions)
    const env = trialEnvironment(home, proxy.base)
    const result = await run({ home, cwd, env })
    const metadata = proxy.result()
    child.stdin.end("\n")
    const { value: receipt } = await lines.next()
    assert.equal((await closed)[0], 0, "replay validation failed")
    const counts = JSON.parse(receipt)
    assert.equal(counts.requests, sessions * turns)
    assert.equal(counts.unknown, 0)
    return { ...result, ...metadata, requests: counts.requests }
  } finally {
    proxy?.close()
    if (child.exitCode === null) child.kill()
    await closed
    rmSync(home, { recursive: true, force: true })
  }
}

const trialEnvironment = (home, url) => {
  const config = join(home, ".codex")
  mkdirSync(config)
  writeFileSync(
    join(config, "config.toml"),
    `model_provider = "harness_bench"
thread_unload_delay_secs = 0

[model_providers.harness_bench]
name = "Harness Bench Replay"
base_url = "${url}"
wire_api = "responses"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0

[features]
plugins = false
apps = false
remote_plugin = false
shell_snapshot = false

[analytics]
enabled = false
`
  )
  return {
    PATH: process.env.PATH,
    HOME: home,
    CODEX_HOME: config,
    TMPDIR: home,
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_NOSYSTEM: "1",
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost"
  }
}

export { buildReplay, withReplay }
