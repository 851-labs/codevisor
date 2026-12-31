import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const CORE = [
  "BUILD.json",
  "VERSION",
  "TARGET",
  "bin/codevisor-server",
  "libexec",
  "plugins",
  "terminal",
  "config"
]
const PAGE_TOOL = "libexec/draw-page"
const LAUNCHER = `#!/bin/sh
set -eu
bin=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$bin/codevisor-server" sandbox "$@"
`
const FORMAT = "1\n"
const PATIENCE_MS = 30_000

export function isBloodRuntime(root) {
  return existsSync(join(root, "libexec/codevisor-runner"))
}

export function buildBloodRunner(root, output) {
  const target = readFileSync(join(root, "TARGET"), "utf8").trim()
  const work = mkdtempSync(join(tmpdir(), "codevisor-runner-"))
  try {
    const core = stageCore(root, join(work, "core"))
    mkdirSync(output, { recursive: true })
    const archives = [
      archive(core, output, `codevisor-runner-${target}`, ["."]),
      archive(root, output, `codevisor-runner-node-${target}`, ["bin/node"]),
      archive(root, output, `codevisor-runner-net-${target}`, ["certificates.pem"]),
      archive(root, output, `codevisor-runner-media-${target}`, ["bin/ffmpeg", PAGE_TOOL])
    ]
    smokeTest(join(work, "installed"), archives)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function stageCore(root, core) {
  for (const name of CORE) {
    if (existsSync(join(root, name)))
      cpSync(join(root, name), join(core, name), { recursive: true })
  }
  rmSync(join(core, PAGE_TOOL), { recursive: true, force: true })
  writeFileSync(join(core, "bin/codevisor-runner"), LAUNCHER, { mode: 0o755 })
  writeFileSync(join(core, "RUNNER_UPDATE"), FORMAT)
  writeFileSync(join(core, "RUNNER_PROTOCOL"), FORMAT)
  return core
}

function archive(folder, output, name, entries) {
  const path = join(output, `${name}.tar.gz`)
  execFileSync("tar", ["-C", folder, "-czf", path, ...entries])
  const digest = createHash("sha256").update(readFileSync(path)).digest("hex")
  writeFileSync(`${path}.sha256`, `${digest}\n`)
  console.log(path)
  return path
}

function smokeTest(installed, archives) {
  mkdirSync(installed)
  for (const path of archives) execFileSync("tar", ["-C", installed, "-xzf", path])

  const words = ["--data-dir", join(installed, "data")]
  const said = spawnSync(join(installed, "bin/codevisor-runner"), words, {
    cwd: installed,
    encoding: "utf8",
    env: { HOME: installed, PATH: "/usr/bin:/bin" },
    timeout: PATIENCE_MS
  })
  assert.equal(said.status, 1, said.stderr)
  assert.match(said.stderr, /no sandbox assignment/)
}
