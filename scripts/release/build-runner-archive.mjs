import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"

import { runtimePackages, workspaceResources } from "./runtime-bundle.mjs"

const native = [
  "node-pty",
  "better-sqlite3",
  "quickjs-emscripten",
  "@jitl/quickjs-ng-wasmfile-release-sync"
]
const media = ["@napi-rs/canvas", "ffmpeg-static", "pdfjs-dist", "sharp"]
const launcher = `#!/bin/sh
set -eu
bin=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
node="$bin/node"
if [ ! -x "$node" ]; then node=node; fi
exec "$node" "$bin/../modules/standalone-main.js" "$@"
`

const bundle = async (root, stage) => {
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: {
      "modules/standalone-main": "packages/runner/dist/standalone/standalone-main.js",
      "modules/standalone-runner": "packages/runner/dist/standalone/standalone-runner.js",
      "packages/agent-runtime/dist/ndjson-worker": "packages/agent-runtime/dist/ndjson-worker.js",
      "packages/files/dist/pdf-preview-worker": "packages/files/dist/pdf-preview-worker.js"
    },
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    splitting: true,
    minify: true,
    metafile: true,
    external: [...native, ...media],
    outdir: stage,
    chunkNames: "modules/[name]-[hash]",
    banner: {
      js: 'import {createRequire as _createRequire} from "node:module"; const require = _createRequire(import.meta.url);'
    },
    plugins: [workspaceResources(join(root, "modules"))]
  })
  writeNotices(root, stage, Object.keys(metafile.inputs))
}

const writeNotices = (root, stage, inputs) => {
  const packages = new Set()
  for (const path of inputs) {
    if (path.startsWith("../")) throw new Error("Dependency outside staged runtime: " + path)
    const match = path.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)
    if (match) packages.add(match[1])
  }
  const notices = []
  for (const name of [...packages].toSorted((a, b) => a.localeCompare(b))) {
    for (const file of readdirSync(join(root, name), { withFileTypes: true })) {
      if (!file.isFile() || !/^(license|copying|notice)(\..+)?$/i.test(file.name)) continue
      const license = readFileSync(join(root, name, file.name), "utf8")
      notices.push(name + "/" + file.name + "\n" + license)
    }
  }
  writeFileSync(join(stage, "THIRD-PARTY-NOTICES.txt"), notices.join("\n\n"))
}

const copyPackages = (root, stage, packages) => {
  for (const directory of packages) {
    cpSync(directory, join(stage, relative(root, directory)), {
      recursive: true,
      filter: (path) => basename(path) !== "node_modules"
    })
  }
}

export const stageRunner = async (runtime, core, extras) => {
  const root = realpathSync(runtime)
  await bundle(root, core)
  mkdirSync(join(core, "bin"))
  writeFileSync(join(core, "bin/codevisor-runner"), launcher, { mode: 0o755 })
  writeFileSync(join(core, "RUNNER_UPDATE"), "1\n")
  writeFileSync(join(core, "RUNNER_PROTOCOL"), "1\n")
  writeFileSync(join(core, "package.json"), JSON.stringify({ type: "module" }))
  for (const file of [
    "BUILD.json",
    "VERSION",
    "TARGET",
    "packages/terminal/resources",
    "packages/automation/resources/automation-skills"
  ]) {
    cpSync(join(root, file), join(core, file), { recursive: true })
  }
  const required = runtimePackages(root, native)
  const previews = runtimePackages(root, media)
  for (const path of required) previews.delete(path)
  copyPackages(root, core, required)
  copyPackages(root, extras, previews)
}

const smokeTest = (node, core) => {
  execFileSync(
    node,
    [
      "--input-type=module",
      "-e",
      `
    import { startStandaloneRunner } from "./modules/standalone-runner.js"
    import pty from "node-pty"
    import {readFileSync} from "node:fs"
    import {newQuickJSWASMModule} from "quickjs-emscripten"
    import variant from "@jitl/quickjs-ng-wasmfile-release-sync"
    import Database from "better-sqlite3"
    if (typeof startStandaloneRunner !== "function" || typeof pty.spawn !== "function") {
      throw new Error("Incomplete standalone runner")
    }
    new Database(":memory:").close()
    const vm = await newQuickJSWASMModule(variant)
    if(vm.evalCode("40+2")!==42)throw new Error("Runner execute unavailable")
    readFileSync("packages/automation/resources/automation-skills/codevisor/SKILL.md")
  `
    ],
    { cwd: core, stdio: "inherit" }
  )
}

const archive = (directory, output, filename, entry = ".") => {
  const path = join(output, filename + ".tar.gz")
  execFileSync("tar", ["-C", directory, "-czf", path, entry])
  const digest = createHash("sha256").update(readFileSync(path)).digest("hex")
  writeFileSync(path + ".sha256", digest + "\n")
  console.log(path)
}

const buildRunner = async (root, output) => {
  const target = readFileSync(join(root, "TARGET"), "utf8").trim()
  if (target !== `linux-${process.arch}` || process.platform !== "linux") {
    throw new Error("Package the runner on its target Linux architecture")
  }
  const work = mkdtempSync(join(tmpdir(), "codevisor-runner-"))
  const core = join(work, "core")
  const extras = join(work, "media")
  try {
    await stageRunner(root, core, extras)
    smokeTest(join(root, "bin/node"), core)
    mkdirSync(output, { recursive: true })
    archive(core, output, "codevisor-runner-" + target)
    archive(root, output, "codevisor-runner-node-" + target, "bin/node")
    archive(
      root,
      output,
      "codevisor-runner-net-" + target,
      "packages/net/native/" + target + "/codevisor_net.node"
    )
    archive(extras, output, "codevisor-runner-media-" + target)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4)
    throw new Error("Expected a staged server runtime and an output directory")
  await buildRunner(resolve(process.argv[2]), resolve(process.argv[3]))
}
