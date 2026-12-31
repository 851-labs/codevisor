import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build } from "esbuild"

import { buildBloodRunner, isBloodRuntime } from "../../apps/server-blood/release/runner.mjs"
import {
  bundledPlugins,
  bundledProviders,
  runtimePackages,
  serverExternals,
  workerEntries,
  workspaceResources
} from "./runtime-bundle.mjs"

const media = ["@napi-rs/canvas", "ffmpeg-static", "pdfjs-dist", "playwright", "sharp"]
const corePackages = serverExternals.filter((name) => !media.includes(name))
const launcher = `#!/bin/sh
set -eu
bin=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
node="$bin/node"
if [ ! -x "$node" ]; then node=node; fi
exec "$node" "$bin/../modules/standalone-main.js" "$@"
`

export const stageRunner = async (runtime, core, extras) => {
  const root = realpathSync(runtime)
  const plugins = bundledPlugins(root)
  await bundle(root, core, plugins)
  writeLauncher(core)
  copyResources(root, core, plugins)
  copyDependencies(root, core, extras)
}

const bundle = async (root, stage, plugins) => {
  const { metafile } = await build({
    absWorkingDir: root,
    outbase: root,
    entryPoints: [
      { out: "modules/standalone-main", in: "apps/server/dist/managed-main.js" },
      { out: "modules/managed-server", in: "apps/server/dist/managed-server.js" },
      {
        out: "modules/standalone-runner",
        in: "packages/runner/dist/standalone/standalone-runner.js"
      },
      ...workerEntries,
      ...plugins.map(({ entry }) => entry)
    ],
    platform: "node",
    target: "node24",
    format: "esm",
    bundle: true,
    splitting: true,
    minify: true,
    metafile: true,
    external: serverExternals,
    outdir: stage,
    chunkNames: "modules/[name]-[hash]",
    banner: {
      js: 'import {createRequire as _createRequire} from "node:module"; const require = _createRequire(import.meta.url);'
    },
    plugins: [workspaceResources(join(root, "modules")), bundledProviders(root)]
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

const writeLauncher = (core) => {
  mkdirSync(join(core, "bin"))
  writeFileSync(join(core, "bin/codevisor-runner"), launcher, { mode: 0o755 })
  writeFileSync(join(core, "RUNNER_UPDATE"), "1\n")
  writeFileSync(join(core, "RUNNER_PROTOCOL"), "1\n")
  writeFileSync(join(core, "package.json"), JSON.stringify({ type: "module" }))
}

const copyResources = (root, core, plugins) => {
  for (const file of [
    "BUILD.json",
    "VERSION",
    "TARGET",
    "packages/automation/resources",
    "packages/plugins/resources",
    "packages/skills/resources",
    "packages/terminal/resources",
    "plugins/popular.json",
    ...plugins.map(({ descriptor }) => descriptor)
  ]) {
    cpSync(join(root, file), join(core, file), { recursive: true })
  }
  const server = join(core, "apps/server/dist")
  mkdirSync(server, { recursive: true })
  for (const file of ["BUILD.json", "VERSION"]) symlinkSync("../../../" + file, join(server, file))
  for (const file of ["config/linear-oauth-client.json", "config/sentry-oauth-client.json"]) {
    if (existsSync(join(root, file))) cpSync(join(root, file), join(server, file))
  }
}

const copyDependencies = (root, core, extras) => {
  const required = runtimePackages(root, corePackages)
  const previews = runtimePackages(root, media)
  for (const path of required) previews.delete(path)
  copyPackages(root, core, required)
  copyPackages(root, extras, previews)

  for (const file of ["package.json", "resources"]) {
    cpSync(
      join(root, "packages/bot-mascot", file),
      join(extras, "node_modules/@codevisor/bot-mascot", file),
      { recursive: true }
    )
  }
}

const copyPackages = (root, stage, packages) => {
  for (const directory of packages) {
    cpSync(directory, join(stage, relative(root, directory)), {
      recursive: true,
      filter: (path) => basename(path) !== "node_modules"
    })
  }
}

const archive = (directory, output, filename, entry = ".") => {
  const path = join(output, filename + ".tar.gz")
  execFileSync("tar", ["-C", directory, "-czf", path, entry])
  const digest = createHash("sha256").update(readFileSync(path)).digest("hex")
  writeFileSync(path + ".sha256", digest + "\n")
  console.log(path)
  return path
}

const smokeTest = (work, { runtime, node, net, previews }) => {
  const install = join(work, "runner")
  mkdirSync(install)
  for (const path of [runtime, node, net]) execFileSync("tar", ["-C", install, "-xzf", path])

  const smoke = join(install, "smoke-runner.mjs")
  cpSync(new URL("./smoke-runner.mjs", import.meta.url), smoke)
  execFileSync(join(install, "bin/node"), [smoke, previews], {
    cwd: work,
    env: { HOME: work, TMPDIR: work, PATH: process.env.PATH, CODEVISOR_NET_DISABLED: "1" },
    stdio: "inherit",
    timeout: 60_000
  })
}

const buildRunner = async (root, output) => {
  const target = readFileSync(join(root, "TARGET"), "utf8").trim()
  if (target !== `linux-${process.arch}` || process.platform !== "linux") {
    throw new Error("Package the runner on its target Linux architecture")
  }
  if (isBloodRuntime(root)) return buildBloodRunner(root, output)

  const work = mkdtempSync(join(tmpdir(), "codevisor-runner-"))
  const core = join(work, "core")
  const extras = join(work, "media")
  try {
    await stageRunner(root, core, extras)
    mkdirSync(output, { recursive: true })
    const runtime = archive(core, output, "codevisor-runner-" + target)
    const node = archive(root, output, "codevisor-runner-node-" + target, "bin/node")
    const net = archive(
      root,
      output,
      "codevisor-runner-net-" + target,
      "packages/net/native/" + target + "/codevisor_net.node"
    )
    const previews = archive(extras, output, "codevisor-runner-media-" + target)
    smokeTest(work, { runtime, node, net, previews })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4)
    throw new Error("Expected a staged server runtime and an output directory")
  await buildRunner(resolve(process.argv[2]), resolve(process.argv[3]))
}
