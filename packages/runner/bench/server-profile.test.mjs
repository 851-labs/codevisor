import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { agentProfile, checkVariant, initAgents } from "./server-profile.mjs"

test("server trials require a matching transport in the running dev instance", () => {
  checkVariant("0,acp-agents", "opencode-acp", "regular")
  checkVariant("1,acp-agents", "antigravity-acp", "kit")
  checkVariant("1,codex-shared", "claude-code", "kit")
  checkVariant("codex-shared", "codex", "shared")
  checkVariant("1", "codex", "kit")
  assert.throws(() => checkVariant(undefined, "gemini", "regular"), /explicitly/)
  assert.throws(() => checkVariant("1", "claude-code", "regular"), /does not match/)
  assert.throws(() => checkVariant("codex", "gemini", "kit"), /does not match/)
  assert.throws(() => checkVariant("codex-shared", "codex", "kit"), /does not match/)
})

test(
  "the server replay launcher only exposes the selected trial to its actual CLI process",
  { skip: process.platform === "win32" },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), "server test's "))
    const cwd = join(home, "workspace")
    t.after(() => rmSync(home, { recursive: true, force: true }))
    mkdirSync(cwd)
    writeFileSync(
      join(home, "claude"),
      [
        "#!/bin/sh",
        'test -z "$CREDENTIAL_FROM_CALLER" || exit 10',
        'if test "$1" = --version; then echo fixture;exit;fi',
        'echo "$$"',
        'echo "$HOME"',
        'echo "$ANTHROPIC_BASE_URL"',
        'echo "$1"'
      ].join("\n"),
      { mode: 0o700 }
    )
    const profile = initAgents({ PATH: home })
    t.after(() => rmSync(profile, { recursive: true, force: true }))
    const data = join(profile, "data")
    mkdirSync(data)
    writeFileSync(join(data, "server-port.json"), JSON.stringify({ pid: 123 }))
    assert.throws(() => agentProfile("claude-code", "124", "kit", profile), /isolated environment/)
    const config = agentProfile("claude-code", "123", "kit", profile)
    assert.equal(config.version, "fixture")
    const env = { HOME: home, ANTHROPIC_BASE_URL: "http://127.0.0.1:55555" }
    const arg = "quoted ' text $HOME"
    const invoke = (directory) =>
      execFileSync(join(profile, "bin/claude"), [arg], {
        cwd: directory,
        env: { CREDENTIAL_FROM_CALLER: "must not be inherited" },
        encoding: "utf8"
      })
        .trim()
        .split("\n")
    const launch = config.prepare({ cwd, env, home })
    assert.throws(() => config.prepare({ cwd, env, home }), /active trial/)
    const [worker, ...values] = invoke(cwd)
    assert(launch.owns(worker))
    assert.deepEqual(values, [home, env.ANTHROPIC_BASE_URL, arg])
    const [other, ...idle] = invoke(home)
    assert(!launch.owns(other))
    assert.deepEqual(idle, [profile, "http://127.0.0.1:1", arg])
    launch.close()
    assert.deepEqual(invoke(cwd).slice(1), idle)
  }
)

test(
  "native servers keep only their own throwaway launch credentials",
  { skip: process.platform === "win32" },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), "server-native-"))
    const cwd = join(home, "workspace")
    t.after(() => rmSync(home, { recursive: true, force: true }))
    mkdirSync(cwd)
    for (const command of ["opencode", "agy"]) {
      writeFileSync(
        join(home, command),
        [
          "#!/bin/sh",
          'if test "$1" = --version; then echo fixture;exit;fi',
          'test -z "$CREDENTIAL_FROM_CALLER" || exit 10',
          'echo "$HOME"',
          'echo "${OPENCODE_PASSWORD:-none}"',
          'echo "${CODEVISOR_MCP_GATEWAY_TOKEN:-none}"',
          'echo "$1"'
        ].join("\n"),
        { mode: 0o700 }
      )
    }
    const profile = initAgents({ PATH: home })
    t.after(() => rmSync(profile, { recursive: true, force: true }))
    const data = join(profile, "data")
    mkdirSync(data)
    writeFileSync(join(data, "server-port.json"), JSON.stringify({ pid: 123 }))
    const password = "spaces, '; ` and $"
    const args = {
      env: {
        OPENCODE_PASSWORD: password,
        CODEVISOR_MCP_GATEWAY_URL: "http://127.0.0.1:1",
        CODEVISOR_MCP_GATEWAY_TOKEN: "throwaway",
        CREDENTIAL_FROM_CALLER: "private"
      },
      cwd,
      encoding: "utf8",
      stdio: "pipe"
    }
    const probe = (agent, cli, argv) => {
      const config = agentProfile(agent, "123", "kit", profile)
      const launch = config.prepare({ cwd, home, env: { HOME: home } })
      try {
        return execFileSync(join(profile, "bin", cli), argv, args)
          .trim()
          .split("\n")
      } finally {
        launch.close()
      }
    }
    assert.deepEqual(probe("opencode", "opencode", ["serve", "--stdio"]), [
      home,
      password,
      "none",
      "serve"
    ])
    assert.deepEqual(probe("opencode-acp", "opencode", ["acp"]), [home, "none", "none", "acp"])
    assert.deepEqual(probe("antigravity-acp", "agy", ["acp"]), [home, "none", "none", "acp"])
    const gemini = "--gemini_dir=" + join(profile, ".gemini")
    assert.deepEqual(probe("antigravity", "agy", [gemini]), [home, "none", "throwaway", gemini])
    const overlay = join(home, "codevisor-antigravity", "account", "gemini")
    mkdirSync(overlay, { recursive: true })
    const arg = "--gemini_dir=" + overlay
    assert.throws(() => probe("antigravity", "agy", [arg]))
    symlinkSync(join(profile, ".gemini/antigravity-cli"), join(overlay, "antigravity-cli"), "dir")
    assert.deepEqual(probe("antigravity", "agy", [arg]), [home, "none", "throwaway", arg])
    assert.throws(() => probe("antigravity", "agy", ["--gemini_dir=/unrelated"]))
    assert.throws(() => probe("antigravity", "agy", ["chat"]))
  }
)
