import { execFileSync } from "node:child_process"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"

import { ghosttyLibrary } from "../ghostty.mjs"
import { dropOthers } from "../keeping.mjs"
import { kept, keyOf, sqliteSources } from "../library.mjs"
import { netLibrary } from "../net.mjs"

export async function windowsEnvironment(repo, output, blooded) {
  const native = await windowsLibrary(repo, output)
  const ghostty = await ghosttyLibrary(repo, output)
  const net = netLibrary(repo, output)
  const libraries = [native, ghostty, net, process.env.LIB]
  return { ...process.env, ...blooded, LIB: libraries.filter(Boolean).join(";") }
}

export async function windowsLibrary(repo, output) {
  const sqlite = sqliteSources(repo)
  const native = join(repo, "apps/server-blood/native")
  const sources = [
    join(sqlite.folder, "sqlite3.c"),
    join(native, "sqlite_host.c"),
    join(native, "windows/disk.c"),
    join(native, "windows/processes.c"),
    join(native, "windows/pty.c")
  ]
  const compiler = process.env.BLOOD_CC || "clang"
  const flags = ["-O2", "-w", "-fms-runtime-lib=dll", `-I${sqlite.folder}`, ...sqlite.flags]
  const key = keyOf(compiler, JSON.stringify(flags), ...sources.map((file) => readFileSync(file)))
  const library = await kept(join(output, "windows", key), async (cwd) => {
    const objects = sources.map((source, index) => {
      const object = `${index}.obj`
      execFileSync(compiler, [...flags, "-c", source, "-o", object], { cwd, stdio: "inherit" })
      return object
    })
    execFileSync("llvm-lib", ["/out:codevisor_native.lib", ...objects], { cwd, stdio: "inherit" })
    for (const file of objects) rmSync(join(cwd, file))
  })
  dropOthers(library)
  return library
}
