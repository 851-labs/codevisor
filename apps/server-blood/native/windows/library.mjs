import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { ghosttyLibrary } from "../ghostty.mjs"
import { dropOthers } from "../keeping.mjs"
import { kept, keyOf, sqliteSources } from "../library.mjs"
import { mascotArt } from "../mascot-art.mjs"
import { netLibrary } from "../net.mjs"
import { quickjsSources } from "../quickjs.mjs"
import { sandboxPrograms } from "../sandbox-programs.mjs"

export async function windowsEnvironment(repo, output, blooded) {
  const ghostty = await ghosttyLibrary(repo, output)
  const net = netLibrary(repo, output)
  const native = await windowsLibrary(repo, output, ghostty, net)
  const libraries = [native, ghostty, net, process.env.LIB]
  return { ...process.env, ...blooded, LIB: libraries.filter(Boolean).join(";") }
}

async function windowsLibrary(repo, output, ghostty, net) {
  const quickjs = await quickjsSources(output)
  const sqlite = sqliteSources(repo)
  const native = join(repo, "apps/server-blood/native")
  const sources = [
    join(quickjs, "quickjs-amalgam.c"),
    join(native, "sandbox_engine.c"),
    join(native, "windows/engine_host.c"),
    join(native, "windows/confinement.c"),
    join(native, "windows/container.c"),
    join(sqlite.folder, "sqlite3.c"),
    join(native, "sqlite_host.c"),
    join(native, "screen_host.c"),
    join(native, "preview_host.c"),
    join(native, "https_client.c"),
    join(native, "windows/account.c"),
    join(native, "windows/dialer.c"),
    join(native, "windows/disk.c"),
    join(native, "windows/machine.c"),
    join(native, "windows/processes.c"),
    join(native, "windows/privacy.c"),
    join(native, "windows/pty.c")
  ]
  const compiler = process.env.BLOOD_CC || "clang"
  const flags = [
    "-O2",
    "-w",
    "-fms-runtime-lib=dll",
    "-DCURL_STATICLIB",
    "-DGHOSTTY_STATIC",
    ...[quickjs, sqlite.folder, join(ghostty, "include"), join(net, "include")].map(
      (folder) => "-I" + folder
    ),
    ...sqlite.flags
  ]
  const headers = [
    join(native, "confinement.h"),
    join(native, "engine_host.h"),
    join(native, "authorities.h"),
    join(native, "windows/curl_once.h")
  ]
  const inputs = [...sources, ...headers].map((file) => readFileSync(file))
  const art = mascotArt(repo) + sandboxPrograms(join(repo, "apps/server-blood"), repo)
  const key = keyOf(art, compiler, JSON.stringify(flags), ...inputs)
  const library = await kept(join(output, "windows", key), async (cwd) => {
    writeFileSync(join(cwd, "resources.c"), art)
    const objects = [...sources, "resources.c"].map((source, index) => {
      const object = `${index}.obj`
      execFileSync(compiler, [...flags, "-c", source, "-o", object], { cwd, stdio: "inherit" })
      return object
    })
    execFileSync("llvm-lib", ["/out:codevisor_native.lib", ...objects], { cwd, stdio: "inherit" })
    rmSync(join(cwd, "resources.c"))
    for (const file of objects) rmSync(join(cwd, file))
  })
  dropOthers(library)
  return library
}
