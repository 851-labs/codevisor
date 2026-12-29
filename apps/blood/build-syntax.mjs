import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { compileMetal, metalBytes } from "./bundle-metal.mjs"
import { macTypography } from "./typography.mjs"
import { windowsSyntax } from "./windows-syntax.mjs"

const script = fileURLToPath(import.meta.url)
const metalSource = fileURLToPath(new URL("./bundle-metal.mjs", import.meta.url))
const maxWorkers = 3
const localSystem = {
  platform: process.platform,
  arch: process.arch,
  env: process.env,
  outputOf,
  compile,
  loadSources,
  compileMetal,
  async shader(tool) {
    return metalBytes(await macTypography(tool, dirname(script)), process.env.CI)
  }
}

export function nativeBuildEnv(libraries, env = process.env, platform = process.platform) {
  const result = { ...env }
  const paths = libraries.filter(Boolean)
  if (!paths.length) return result

  if (platform === "win32") {
    for (const key of Object.keys(result)) {
      if (key.toUpperCase() !== "LIB") continue
      if (result[key]) paths.push(result[key])
      delete result[key]
    }
    result.LIB = paths.join(";")
  } else {
    result.LIBRARY_PATH = [...paths, env.LIBRARY_PATH].filter(Boolean).join(":")
  }
  return result
}

export async function buildSyntax(output, tool, system = localSystem) {
  const tools = toolchain(tool, system)
  const source = await system.loadSources()
  const folder = resolve(dirname(output), "syntax")
  mkdirSync(folder, { recursive: true })

  const build = { folder, system, tools }
  const grammars = await library(build, grammarLibrary(source, tools))
  let metal
  if (system.platform === "darwin")
    metal = { flags: tools.cFlags, bytes: await system.shader(tool) }
  const syntax = await library(build, syntaxLibrary(source, tools, metal))
  return [syntax, grammars]
}

export function stamp(settings, files, metal) {
  const hash = createHash("sha256")
  hash.update(JSON.stringify(settings))
  for (const file of files) {
    const info = lstatSync(file)
    if (info.isDirectory()) continue
    if (!info.isFile()) throw new Error("Unexpected native syntax input")
    hash.update(JSON.stringify([file, info.size]))
    hash.update(readFileSync(file))
  }
  if (metal) {
    hash.update(JSON.stringify([metal.flags, metal.bytes.length]))
    hash.update(metal.bytes)
  }
  return hash.digest("hex")
}

export function macFlags(architectures, host, minimum = "15.0") {
  const local = host === "x64" ? "x86_64" : host
  const arch = architectures.includes(local) ? local : architectures[0]
  if (!["arm64", "x86_64"].includes(arch)) throw new Error("Unsupported Blood architecture")
  if (!/^\d+(?:\.\d+){0,2}$/.test(minimum)) throw new Error("Invalid macOS deployment target")
  return ["-arch", arch, "-mmacosx-version-min=" + minimum]
}

function sources(dir) {
  return readdirSync(dir, { recursive: true })
    .toSorted((left, right) => {
      if (left < right) return -1
      return left > right ? 1 : 0
    })
    .map((item) => join(dir, item))
}

function outputOf(executable, args) {
  const probe = spawnSync(executable, args, { encoding: "utf8", timeout: 5000 })
  if (probe.error) throw probe.error
  if (probe.status !== 0) throw new Error(executable + " toolchain check failed")
  return (probe.stdout + probe.stderr).trim()
}

function toolchain(tool, system) {
  if (system.platform === "win32") return windowsSyntax(system.arch, system.env)
  const flags = ["-fPIC", ...target(tool, system)]
  return {
    scripts: [],
    settings: [system.env.SDKROOT],
    c: "cc",
    cpp: "c++",
    cFlags: flags,
    cppFlags: [...flags, "-std=c++17", "-O1"],
    object: ".o",
    filename: (name) => "lib" + name + ".a",
    archive: (output, objects) => ["ar", ["rcs", output, ...objects]]
  }
}

function target(tool, system) {
  if (system.platform !== "darwin") return []
  const path = isAbsolute(tool) ? tool : system.outputOf("/usr/bin/which", [tool])
  const archs = system.outputOf("/usr/bin/lipo", ["-archs", path])
  return macFlags(archs.split(/\s+/), system.arch, system.env.MACOSX_DEPLOYMENT_TARGET)
}

async function loadSources() {
  const { grammarFiles, root, vendor } = await import("../desktop/syntax/grammars.mjs")
  return {
    grammarFiles,
    root,
    vendor,
    native: fileURLToPath(new URL("../desktop/syntax", import.meta.url)),
    syntaxHost: fileURLToPath(new URL("./syntax_host.cpp", import.meta.url)),
    async assets() {
      const { syntaxAssets } = await import("../desktop/syntax/assets.mjs")
      return syntaxAssets()
    }
  }
}

function grammarLibrary({ native, vendor, grammarFiles }, tools) {
  return {
    name: "codevisor_grammars",
    files: [join(native, "grammars.mjs"), ...sources(vendor)],
    compiler: tools.c,
    flags: [
      ...tools.cFlags,
      "-std=gnu11",
      "-w",
      "-I",
      join(vendor, "runtime/lib/include"),
      "-I",
      join(vendor, "runtime/lib/src"),
      "-I",
      join(vendor, "typescript/typescript/src")
    ],
    prepare: (work) => prepareGrammars(work, grammarFiles)
  }
}

function syntaxLibrary({ native, vendor, root, syntaxHost, assets }, tools, metal) {
  const themes = join(root, "../CodevisorTheming/Sources/CodevisorTheming/Resources/Themes")
  return {
    name: "codevisor_syntax",
    metal,
    files: [
      syntaxHost,
      ...(metal ? [metalSource] : []),
      ...sources(native),
      ...sources(join(root, "Resources/Queries")),
      ...sources(themes),
      join(vendor, "runtime/lib/include/tree_sitter/api.h"),
      join(vendor, "include/CodeHighlighterGrammars.h")
    ],
    compiler: tools.cpp,
    version: tools.cppVersion,
    objectArgs: tools.cppObject,
    flags: [
      ...tools.cppFlags,
      "-I",
      join(vendor, "runtime/lib/include"),
      "-I",
      join(vendor, "include")
    ],
    async prepare(work) {
      writeFileSync(join(work, "syntax-assets.hpp"), await assets())
      return [join(native, "query.cpp"), syntaxHost]
    }
  }
}

async function compile(tool, args) {
  const child = spawn(tool, args, { stdio: ["ignore", "inherit", "inherit"] })
  const [code] = await once(child, "exit")
  if (code !== 0) throw new Error(tool + " could not build the syntax library")
}

function revision({ system, tools }, { compiler, version, flags, files, metal }) {
  return stamp(
    [
      system.platform,
      system.arch,
      process.versions.unicode,
      tools.settings,
      compiler,
      system.outputOf(compiler, version ?? ["--version"]),
      flags
    ],
    [script, ...tools.scripts, ...files],
    metal
  )
}

async function library(build, spec) {
  const { folder, system, tools } = build
  const directory = join(folder, spec.name + "-" + revision(build, spec))
  const filename = tools.filename(spec.name)
  const output = join(directory, filename)
  if (cached(output)) return directory

  const work = mkdtempSync(join(folder, "." + spec.name + "-"))
  try {
    const objects = await compileObjects(work, build, spec)
    if (spec.metal) objects.push(system.compileMetal(work, spec.metal.flags, spec.metal.bytes))
    const archive = join(work, filename)
    await system.compile(...tools.archive(archive, objects))
    publish(archive, output)
    return directory
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function compileObjects(work, { system, tools }, spec) {
  const inputs = await spec.prepare(work)
  const objects = inputs.map((_, index) => join(work, index + tools.object))
  let index = 0
  async function worker() {
    while (index < inputs.length) {
      const i = index++
      const args = spec.objectArgs
        ? spec.objectArgs(work, inputs[i], objects[i])
        : ["-I", work, "-c", inputs[i], "-o", objects[i]]
      await system.compile(spec.compiler, [...spec.flags, ...args])
    }
  }

  const count = Math.min(maxWorkers, inputs.length)
  const jobs = await Promise.allSettled(Array.from({ length: count }, worker))
  for (const job of jobs) if (job.status === "rejected") throw job.reason
  return objects
}

function cached(output) {
  return lstatSync(output, { throwIfNoEntry: false })?.isFile()
}

function publish(archive, output) {
  mkdirSync(dirname(output), { recursive: true })
  try {
    linkSync(archive, output)
  } catch (error) {
    if (error.code !== "EEXIST" || !cached(output)) throw error
  }
}

function prepareGrammars(work, grammarFiles) {
  const inputs = grammarFiles(work)
  const swift = join(work, "swift-scanner.c")
  if (!inputs.includes(swift)) throw new Error("Missing generated Swift scanner")

  const source = readFileSync(swift, "utf8")
  const allocation = /calloc\s*\(\s*([01])\s*,\s*sizeof\s*\(\s*struct\s+ScannerState\s*\)\s*\)/g
  const matches = [...source.matchAll(allocation)]
  if (matches.length !== 1) throw new Error("Review the updated Swift scanner allocation")
  if (matches[0][1] === "0") {
    writeFileSync(swift, source.replace(allocation, "calloc(1, sizeof(struct ScannerState))"))
  }
  return inputs
}
