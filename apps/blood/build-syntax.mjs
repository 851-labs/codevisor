import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"

import { grammarFiles, root, vendor } from "../desktop/syntax/grammars.mjs"
import { compileMetal, metalBytes } from "./bundle-metal.mjs"
import { macTypography } from "./typography.mjs"

const script = fileURLToPath(import.meta.url)
const metalSource = fileURLToPath(new URL("./bundle-metal.mjs", import.meta.url))
const syntaxHost = fileURLToPath(new URL("./syntax_host.cpp", import.meta.url))
const native = fileURLToPath(new URL("../desktop/syntax", import.meta.url))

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

function sources(dir) {
  return readdirSync(dir, { recursive: true })
    .toSorted((left, right) => {
      if (left < right) return -1
      return left > right ? 1 : 0
    })
    .map((item) => join(dir, item))
}

function outputOf(executable, args) {
  return execFileSync(executable, args, { encoding: "utf8", timeout: 5000 }).trim()
}

export function macFlags(architectures, host, minimum = "15.0") {
  const local = host === "x64" ? "x86_64" : host
  const arch = architectures.includes(local) ? local : architectures[0]
  if (!["arm64", "x86_64"].includes(arch)) throw new Error("Unsupported Blood architecture")
  if (!/^\d+(?:\.\d+){0,2}$/.test(minimum)) throw new Error("Invalid macOS deployment target")
  return ["-arch", arch, "-mmacosx-version-min=" + minimum]
}

function target(tool) {
  if (process.platform !== "darwin") return []
  const path = isAbsolute(tool) ? tool : outputOf("/usr/bin/which", [tool])
  const archs = outputOf("/usr/bin/lipo", ["-archs", path])
  return macFlags(archs.split(/\s+/), process.arch, process.env.MACOSX_DEPLOYMENT_TARGET)
}

async function compile(tool, args) {
  const child = spawn(tool, args, { stdio: ["ignore", "inherit", "inherit"] })
  const [code] = await once(child, "exit")
  if (code !== 0) throw new Error(tool + " could not build the syntax library")
}

async function library(folder, name, inputsForCache, compiler, flags, prepare, metal) {
  const revision = stamp(
    [
      process.platform,
      process.arch,
      process.versions.unicode,
      process.env.SDKROOT,
      compiler,
      outputOf(compiler, ["--version"]),
      flags
    ],
    [script, ...inputsForCache],
    metal
  )
  const directory = join(folder, name + "-" + revision)
  const output = join(directory, "lib" + name + ".a")
  if (lstatSync(output, { throwIfNoEntry: false })?.isFile()) return directory

  const work = mkdtempSync(join(folder, "." + name + "-"))
  try {
    const inputs = await prepare(work)
    const objects = inputs.map((_, index) => join(work, index + ".o"))
    let index = 0
    async function worker() {
      while (index < inputs.length) {
        const i = index++
        await compile(compiler, [...flags, "-I", work, "-c", inputs[i], "-o", objects[i]])
      }
    }
    const jobs = await Promise.allSettled(
      Array.from({ length: Math.min(3, inputs.length) }, worker)
    )
    for (const job of jobs) if (job.status === "rejected") throw job.reason

    if (metal) objects.push(compileMetal(work, metal.flags, metal.bytes))
    const archive = join(work, "library.a")
    await compile("ar", ["rcs", archive, ...objects])
    mkdirSync(directory, { recursive: true })
    renameSync(archive, output)
    return directory
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export async function buildSyntax(output, tool) {
  if (process.platform === "win32") return []
  const folder = join(dirname(output), "syntax")
  mkdirSync(folder, { recursive: true })
  const flags = ["-fPIC", ...target(tool)]
  const includes = [...flags, "-I", join(vendor, "runtime/lib/include")]
  let metal
  if (process.platform === "darwin") {
    const shader = await macTypography(tool, dirname(script))
    metal = { flags, bytes: metalBytes(shader, process.env.CI) }
  }
  const grammars = await library(
    folder,
    "codevisor_grammars",
    [join(native, "grammars.mjs"), ...sources(vendor)],
    "cc",
    [
      ...includes,
      "-std=gnu11",
      "-w",
      "-I",
      join(vendor, "runtime/lib/src"),
      "-I",
      join(vendor, "typescript/typescript/src")
    ],
    grammarFiles
  )
  const themes = join(root, "../CodevisorTheming/Sources/CodevisorTheming/Resources/Themes")
  const syntax = await library(
    folder,
    "codevisor_syntax",
    [
      syntaxHost,
      ...(metal ? [metalSource] : []),
      ...sources(native),
      ...sources(join(root, "Resources/Queries")),
      ...sources(themes),
      join(vendor, "runtime/lib/include/tree_sitter/api.h"),
      join(vendor, "include/CodeHighlighterGrammars.h")
    ],
    "c++",
    [...includes, "-std=c++17", "-O1", "-I", join(vendor, "include")],
    async (dir) => {
      const { syntaxAssets } = await import("../desktop/syntax/assets.mjs")
      writeFileSync(join(dir, "syntax-assets.hpp"), syntaxAssets())
      return [join(native, "query.cpp"), syntaxHost]
    },
    metal
  )
  return [syntax, grammars]
}
