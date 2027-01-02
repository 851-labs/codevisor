import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { dropOthers } from "./keeping.mjs"
import { OLDEST_MACOS } from "./macos.mjs"
import { mascotArt } from "./mascot-art.mjs"
import { ARCH } from "./target.mjs"

const OWN_SOURCES = [
  "sqlite_host.c",
  "account.c",
  "launching.c",
  "pty_host.c",
  "child_host.c",
  "process_table.c",
  "process_usage.c",
  "screen_host.c",
  "preview_host.c",
  "disk.c",
  "machine_load.c",
  "sandbox_engine.c",
  "engine_host_unix.c",
  process.platform === "darwin" ? "confinement_macos.c" : "confinement_linux.c",
  "seal.c"
]
const PROGRESS_LEFT_OUT = "SQLITE_OMIT_PROGRESS_CALLBACK"
const OWN_HEADERS = ["confinement.h", "engine_host.h", "launching.h"]

const run = promisify(execFile)

export async function nativeLibrary({ cwd, repo, output, compiler, ghostty, net, quickjs }) {
  const { sandboxPrograms } = await import("./sandbox-programs.mjs")
  const sqlite = sqliteSources(repo)
  const native = (name) => join(cwd, "native", name)
  const https = join(repo, "packages/blood/https/native")
  const texts = [
    readFileSync(join(https, "authorities.c")),
    readFileSync(join(https, "https_client.c")),
    readFileSync(join(https, "dialer.c")),
    readFileSync(join(sqlite.folder, "sqlite3.c")),
    readFileSync(join(quickjs, "quickjs-amalgam.c")),
    ...OWN_SOURCES.map((name) => readFileSync(native(name))),
    sandboxPrograms(cwd, repo),
    mascotArt(repo)
  ]
  const libraries = [ghostty, net].map((folder) => join(folder, "include"))
  const includes = [join(cwd, "native"), https, sqlite.folder, ...libraries, quickjs]
  const args = ["-O2", "-fPIC", "-w", ...includes.map((path) => `-I${path}`), ...sqlite.flags]
  if (process.platform === "darwin") args.push(`-mmacosx-version-min=${OLDEST_MACOS}`)

  const headers = OWN_HEADERS.map((name) => readFileSync(native(name), "utf8"))
  headers.push(readFileSync(join(https, "authorities.h"), "utf8"))
  const settings = JSON.stringify([ARCH, compiler, args, headers])
  const objects = await Promise.all(
    texts.map((text) => compiled(output, compiler, args, settings, text))
  )
  const library = await archived(output, objects)
  dropOthers(...objects)
  dropOthers(library)
  return library
}

export function sqliteSources(repo) {
  const db = createRequire(join(repo, "packages/db/package.json"))
  const root = dirname(db.resolve("better-sqlite3/package.json"))
  const defines = readFileSync(join(root, "deps/defines.gypi"), "utf8")
  const options = [...defines.matchAll(/^\s+'((?:HAVE|SQLITE)_[^']+)',$/gm)].map(([, name]) => name)
  const flags = options.filter((name) => name !== PROGRESS_LEFT_OUT).map((name) => `-D${name}`)
  if (!flags.includes("-DSQLITE_DQS=0")) throw new Error("SQLite build options not found")
  return { folder: join(root, "deps/sqlite3"), flags }
}

function compiled(output, compiler, args, settings, text) {
  return kept(join(output, "native/objects", keyOf(settings, text)), async (staging) => {
    const source = join(staging, "source.c")
    writeFileSync(source, text)
    await run(compiler, [...args, "-c", source, "-o", join(staging, "object.o")])
    rmSync(source)
  })
}

function archived(output, objects) {
  return kept(join(output, "native", keyOf(...objects)), async (staging) => {
    const files = await Promise.all(
      objects.map(async (folder, index) => {
        const named = join(staging, `${index}.o`)
        await run("cp", [join(folder, "object.o"), named])
        return named
      })
    )
    await run("ar", ["rcs", join(staging, "libcodevisor_native.a"), ...files])
    for (const file of files) rmSync(file)
  })
}

export async function kept(folder, build) {
  if (existsSync(folder)) return folder
  mkdirSync(dirname(folder), { recursive: true })
  const staging = mkdtempSync(`${folder}-`)
  try {
    await build(staging)
    if (!existsSync(folder)) renameSync(staging, folder)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return folder
}

export function keyOf(...parts) {
  const hash = createHash("sha256")
  for (const part of parts) hash.update(part)
  return hash.digest("hex").slice(0, 16)
}
