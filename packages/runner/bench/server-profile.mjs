import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { harnessKitSelection } from "@codevisor/adapter-harness-kit"
import { locateExecutableOnPath } from "@codevisor/agent-runtime"

const checkVariant = (setting, agent, mode) => {
  assert(setting, "set CODEVISOR_HARNESS_KIT explicitly when starting the dev server")
  const kit = harnessKitSelection(setting)
  const key = { codex: "codex", "claude-code": "claude" }[agent] ?? "acp"
  let active = kit[key] ? "kit" : "regular"
  if (key === "codex" && kit.shared) active = "shared"
  assert.equal(mode, active, "the requested variant does not match the running Codevisor transport")
}

const commands = {
  "claude-code": "claude",
  gemini: "gemini",
  opencode: "opencode",
  antigravity: "agy",
  "opencode-acp": "opencode",
  "antigravity-acp": "agy"
}
const prefix = "codevisor-agent-replay-"
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
const isolatedExec = (cli, env, passthrough = []) => {
  const args = Object.entries(env).map(([name, value]) => quote(name + "=" + value))
  for (const name of passthrough) args.push(name + '="$' + name + '"')
  return "exec /usr/bin/env -i " + args.join(" ") + " " + quote(cli) + ' "$@"'
}

const initAgents = (environment = process.env) => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  const bin = join(profile, "bin")
  mkdirSync(bin)
  const gemini = join(profile, ".gemini")
  const settings = join(gemini, "antigravity-cli")
  mkdirSync(settings, { recursive: true })
  writeFileSync(join(settings, "settings.json"), JSON.stringify({ modelProvider: "gemini" }))
  const idle = {
    PATH: environment.PATH,
    HOME: profile,
    TMPDIR: profile,
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ANTHROPIC_API_KEY: "replay-only",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
    GEMINI_API_KEY: "replay-only",
    SSH_CLIENT: "127.0.0.1 0 0",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1:1",
    GEMINI_CLI_HOME: profile,
    CLAUDE_CONFIG_DIR: join(profile, ".claude"),
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1"
  }
  const binaries = {}
  for (const command of new Set(Object.values(commands))) {
    const cli = locateExecutableOnPath(command, environment)
    if (!cli) continue
    binaries[command] = cli
    const active = quote(join(profile, command + ".active"))
    const script = [
      "#!/bin/sh",
      "set -eu",
      "if test -f " + active + "; then . " + active + "; fi",
      isolatedExec(cli, idle),
      ""
    ]
    writeFileSync(join(bin, command), script.join("\n"), { mode: 0o700, flag: "wx" })
  }
  assert(Object.keys(binaries).length, "install at least one supported CLI")
  writeFileSync(join(profile, "commands.json"), JSON.stringify(binaries))
  const path = "export PATH=" + quote(bin) + ':"$PATH"'
  writeFileSync(join(profile, ".zshrc"), path + "\n")
  writeFileSync(
    join(profile, "dev-env"),
    [
      path,
      "export ZDOTDIR=" + quote(profile),
      "export HOME=" + quote(profile),
      "export CODEVISOR_DEV_DATA_DIR=" + quote(join(profile, "data")),
      "export CODEVISOR_DEV_LOGS_DIR=" + quote(join(profile, "logs")),
      "export CODEVISOR_DEV_CACHE_DIR=" + quote(join(profile, "cache")),
      ...Object.entries(idle)
        .filter(([name]) => /^(ANTHROPIC_|GEMINI_|GOOGLE_GEMINI_|CLAUDE_)/.test(name))
        .map(([name, value]) => "export " + name + "=" + quote(value)),
      ""
    ].join("\n")
  )
  return profile
}

const agentProfile = (agent, pid, mode, homeDir = process.env.REPLAY_HOME) => {
  const profile = realpathSync(homeDir)
  assert.equal(dirname(profile), realpathSync(tmpdir()))
  assert(basename(profile).startsWith(prefix))
  const dir = join(profile, "data")
  const listener = JSON.parse(readFileSync(join(dir, "server-port.json"), "utf8"))
  assert.equal(
    String(listener.pid),
    pid,
    "expected a dev server started with the isolated environment"
  )
  assert(["regular", "kit"].includes(mode))
  assert(Object.hasOwn(commands, agent))
  const command = commands[agent]
  const cli = JSON.parse(readFileSync(join(profile, "commands.json"), "utf8"))[command]
  assert(cli, "missing " + command + " when initializing replay profile")
  const version = execFileSync(join(profile, "bin", command), ["--version"], {
    encoding: "utf8"
  }).trim()
  const file = join(profile, command + ".active")
  const prepare = ({ home, cwd, env }) => {
    assert(!existsSync(file), "active trial already exists")
    const passthrough = []
    const guards = []
    if (agent === "opencode") {
      guards.push('  test "$1" = serve && test "$2" = --stdio || exit 11')
      passthrough.push("OPENCODE_PASSWORD")
    }
    if (agent === "antigravity") {
      guards.push(
        "  isolated=0",
        '  for arg in "$@"; do',
        '    case "$arg" in',
        "      " + quote("--gemini_dir=" + join(profile, ".gemini")) + ") isolated=1;;",
        "      --gemini_dir=*/codevisor-antigravity/*/gemini)",
        '        test "${arg#--gemini_dir=}/antigravity-cli" -ef ' +
          quote(join(profile, ".gemini/antigravity-cli")) +
          " || exit 11",
        "        isolated=1;;",
        "      --gemini_dir*) exit 11;;",
        "    esac",
        "  done",
        '  test "$isolated" = 1 || exit 12'
      )
      passthrough.push("CODEVISOR_MCP_GATEWAY_URL", "CODEVISOR_MCP_GATEWAY_TOKEN")
      env = { ...env, SSH_CLIENT: "127.0.0.1 0 0", AGY_CLI_DISABLE_AUTO_UPDATE: "true" }
    }
    const script = [
      'if test "$(pwd -P)" = ' + quote(realpathSync(cwd)) + "; then",
      ...guards,
      "  : > " + quote(join(home, "worker-")) + "$$",
      "  " + isolatedExec(cli, env, passthrough),
      "fi",
      ""
    ].join("\n")
    writeFileSync(file + ".tmp", script, { flag: "wx", mode: 0o600 })
    renameSync(file + ".tmp", file)
    return {
      owns: (worker) => existsSync(join(home, "worker-" + worker)),
      close: () => rmSync(file)
    }
  }
  return { dir, version, prepare }
}

const profilePrefix = "codevisor-codex-replay-"
const initial = `model_provider="isolated"
[model_providers.isolated]
name="Isolated local replay"
base_url="http://127.0.0.1:1/v1"
wire_api="responses"
request_max_retries = 0
stream_max_retries = 0
[features]
plugins = false
apps = false
remote_plugin = false
[analytics]
enabled = false
`

const initCodex = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), profilePrefix)))
  writeFileSync(join(home, "config.toml"), initial, { flag: "wx" })
  return home
}

const codexProfile = (root, lsof) => {
  const profile = realpathSync(process.env.CODEX_HOME)
  const config = join(profile, "config.toml")
  assert.equal(dirname(profile), realpathSync(tmpdir()))
  assert(basename(profile).startsWith(profilePrefix))
  assert(!existsSync(join(profile, "auth.json")))
  assert(lstatSync(config).isFile())
  assert.equal(readFileSync(config, "utf8"), initial, "use a fresh isolated profile from --init")
  const codex = (...args) =>
    execFileSync("codex", args, {
      env: { PATH: process.env.PATH, HOME: profile, CODEX_HOME: profile },
      maxBuffer: 8 * 1024 * 1024
    })
  const version = codex("--version").toString().trim()
  const bundled = codex("debug", "models", "--bundled")
  assert(JSON.parse(bundled).models.length > 0)

  return {
    version,
    bundled,
    dir: join(root, "tmp/.codevisor/data"),
    prepare: ({ env }) => {
      copyFileSync(join(env.CODEX_HOME, "config.toml"), config)
      return {
        owns: (_, name) => name.endsWith("/codex"),
        check: (current) => {
          const paths = lsof("-p", current.map(([id]) => id).join(","), "-Fn").split(/^p(?=\d+$)/m)
          for (const [id] of current) {
            const files = paths.find((group) => group.startsWith(id + "\n"))
            assert(files?.includes("\nn" + profile + "/"), "wrong Codex profile, no prompt sent")
          }
        },
        close: () => writeFileSync(config, initial)
      }
    }
  }
}
export { agentProfile, checkVariant, codexProfile, initAgents, initCodex }
