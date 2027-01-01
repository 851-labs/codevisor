import { execFileSync } from "node:child_process"
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

import { build } from "esbuild"

import { ghosttyLibrary } from "../native/ghostty.mjs"

const NODE_PACKAGE = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//
const CRATE = "codevisor-net-c"
const LICENSE = /(^|\/)(license|copying|notice|copyright)([-._][^/]*)?$/i
const LICENSE_DEPTH = "{*,*/*,*/*/*}"
const MESSAGE_BYTES = 256 * 1024 * 1024

export async function writeNotices({ repo, server, root, inputs, toolchain }) {
  const sandbox = await sandboxInputs(repo, server)
  const sources = [
    ...nodePackages(repo, [...inputs, ...sandbox]),
    ...crates(repo),
    ...(await engines(repo, toolchain))
  ]
  const notices = sources.toSorted(byName).flatMap(({ name, folder }) => noticesIn(name, folder))
  writeFileSync(join(root, "THIRD-PARTY-NOTICES.txt"), `${notices.join("\n\n")}\n`)
}

function noticesIn(name, folder) {
  const files = globSync(LICENSE_DEPTH, { cwd: folder, withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
  return files.map((file) => `${name}/${relative(folder, file)}\n${readFileSync(file, "utf8")}`)
}

function nodePackages(repo, inputs) {
  const folders = new Set(inputs.flatMap((path) => NODE_PACKAGE.exec(path)?.[1] ?? []))
  return [...folders].map((folder) => ({
    name: folder.slice(folder.lastIndexOf("node_modules/") + "node_modules/".length),
    folder: join(repo, folder)
  }))
}

async function sandboxInputs(repo, server) {
  const { metafile } = await build({
    absWorkingDir: repo,
    entryPoints: globSync(join(server, "sandbox/program/{preparing,running,drawing}.mjs")),
    nodePaths: [join(repo, "packages/automation/node_modules")],
    mainFields: ["module", "main"],
    platform: "neutral",
    outdir: "unused",
    bundle: true,
    write: false,
    metafile: true
  })
  return Object.keys(metafile.inputs)
}

function crates(repo) {
  const host = /host: (.+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1]
  const words = ["metadata", "--format-version=1", "--locked", `--filter-platform=${host}`]
  const cwd = join(repo, "apps/server-blood/native/net")
  const said = execFileSync("cargo", words, { cwd, encoding: "utf8", maxBuffer: MESSAGE_BYTES })
  const { packages, resolve } = JSON.parse(said)
  const used = reachable(resolve.nodes, packages.find(({ name }) => name === CRATE).id)
  return packages
    .filter(({ id, source }) => used.has(id) && source !== null)
    .map(({ name, manifest_path: manifest }) => ({ name, folder: dirname(manifest) }))
}

function reachable(nodes, start) {
  const known = new Map(nodes.map(({ id, dependencies }) => [id, dependencies]))
  const found = new Set([start])
  for (const id of found) for (const next of known.get(id)) found.add(next)
  return found
}

async function engines(repo, toolchain) {
  const built = join(repo, "tmp/blood-server")
  return [
    { name: "blood", folder: toolchain },
    { name: "ghostty-vt", folder: await ghosttyLibrary(repo, built) },
    { name: "quickjs", folder: join(built, "quickjs") }
  ].filter(({ folder }) => existsSync(folder))
}

function byName(left, right) {
  return left.name.localeCompare(right.name)
}
