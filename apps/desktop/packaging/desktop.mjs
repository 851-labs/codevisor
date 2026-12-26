import {
  chmodSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { alpha } from "../dev-bundle.mjs"
import { checkBinary, targets } from "./binary.mjs"
import { desktopResources } from "./resources.mjs"
import { prepareServer } from "./runtime.mjs"
import { writeZip } from "./zip.mjs"

const desktop = fileURLToPath(new URL("../", import.meta.url))
const { name } = alpha
const usage = [
  "node apps/desktop/packaging/package.mjs --target TRIPLE --binary PATH [--out DIRECTORY] [--server-runtime DIRECTORY]",
  "Provide an already built codevisor-desktop (Windows: codevisor-desktop.exe).",
  "Optionally include a trusted, prepared Codevisor server for the same target.",
  "Targets:",
  ...Array.from(targets.keys(), (target) => "  " + target),
  "Creates a new target folder under --out (default apps/desktop/.artifacts/packages)."
].join("\n")

export async function packageDesktop(args) {
  const options = parseOptions(args)
  if (options.help) return usage
  const { binary, target, out } = options
  const { os } = targets.get(target)
  const layout = layoutFor(os)
  validateInput(binary, layout.input)

  const directory = join(out, target)
  const server = options.runtime && prepareServer(options.runtime, target, directory)
  const archive = join(directory, "Codevisor-Rust-Alpha-" + target + ".zip")
  mkdirSync(out, { recursive: true })
  mkdirSync(directory)
  try {
    const entries = stage(directory, layout, binary, target, server)
    await writeZip(archive, entries)
    return [join(directory, layout.root), archive].join("\n")
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}

function parseOptions(args) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      target: { type: "string" },
      binary: { type: "string" },
      "server-runtime": { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" }
    }
  })
  if (values.help) return values
  const keys = tokens.filter((token) => token.kind === "option").map((token) => token.name)
  if (new Set(keys).size !== keys.length) throw new Error("Duplicate option\n" + usage)
  if (!targets.has(values.target)) throw new Error("Missing or unsupported --target\n" + usage)
  if (!values.binary || values.out === "" || values["server-runtime"] === "") throw new Error(usage)
  const out = resolve(values.out ?? join(desktop, ".artifacts", "packages"))
  if (/[\r\n]/.test(out)) throw new Error("Expected a single-line output directory")
  return {
    target: values.target,
    binary: resolve(values.binary),
    out,
    runtime: values["server-runtime"]
  }
}

function layoutFor(os) {
  if (os === "macos") {
    return {
      os,
      root: name + ".app",
      input: "codevisor-desktop",
      executable: "Contents/MacOS/" + name
    }
  }
  const input = os === "windows" ? "codevisor-desktop.exe" : "codevisor-desktop"
  return { os, root: name, input, executable: input }
}

function validateInput(binary, expected) {
  if (basename(binary) !== expected) throw new Error("Expected Cargo artifact named " + expected)
  const stat = lstatSync(binary)
  if (!stat.isFile()) throw new Error("Expected a regular client binary")
  if (stat.size >= 0xffffffff) throw new Error("Client exceeds the ZIP32 size limit")
}

function stage(directory, layout, binary, target, server) {
  const entries = []
  function add(relative, mode = 0o644, details) {
    const entryName = layout.root + "/" + relative
    const path = join(directory, entryName)
    mkdirSync(dirname(path), { recursive: true })
    entries.push({ name: entryName, mode, path, ...details })
    return path
  }

  const executable = add(layout.executable, 0o755)
  copyFileSync(binary, executable, constants.COPYFILE_EXCL)
  checkBinary(executable, target)
  for (const [relative, contents] of desktopResources(layout.os)) {
    writeFileSync(add(relative), contents, { flag: "wx" })
  }
  if (server) server(add)
  if (process.platform !== "win32") {
    for (const entry of entries) if (!entry.link) chmodSync(entry.path, entry.mode)
  }
  return entries
}
