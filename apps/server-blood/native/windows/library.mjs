import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

import { allowSandboxRuntime } from "../../../../scripts/windows-sandbox-runtime.mjs"
import { ghosttyLibrary } from "../ghostty.mjs"
import { dropOthers } from "../keeping.mjs"
import { kept, keyOf, sqliteSources } from "../library.mjs"
import { mascotArt } from "../mascot-art.mjs"
import { netLibrary } from "../net.mjs"
import { quickjsSources } from "../quickjs.mjs"
import { sandboxPrograms } from "../sandbox-programs.mjs"
import { windowsZones } from "./zones.mjs"

export function copyWindowsRuntime(bin) {
  const redist = process.env.VCToolsRedistDir
  const name = "vcruntime140.dll"
  const target = join(bin, name)
  if (!redist) {
    if (existsSync(target)) allowSandboxRuntime(target)
    return
  }
  const x64 = join(redist, "x64")
  const crt = readdirSync(x64).find((folder) => /^Microsoft\.VC\d+\.CRT$/i.test(folder))
  if (!crt) throw new Error("Missing x64 Visual C++ redistributable")
  mkdirSync(bin, { recursive: true })
  const source = join(x64, crt, name)
  if (!existsSync(target) || !readFileSync(target).equals(readFileSync(source))) {
    copyFileSync(source, target)
  }
  allowSandboxRuntime(target)
}

export async function windowsEnvironment(repo, output, blooded) {
  const net = await netLibrary(repo, output)
  const ghostty = await ghosttyLibrary(repo, output)
  const native = await windowsLibrary(repo, output, ghostty, net)
  const libraries = [native, ghostty, net, process.env.LIB]
  return { ...process.env, ...blooded, LIB: libraries.filter(Boolean).join(";") }
}

async function windowsLibrary(repo, output, ghostty, net) {
  const quickjs = await quickjsSources(output)
  const sqlite = sqliteSources(repo)
  const native = join(repo, "apps/server-blood/native")
  const https = join(repo, "packages/blood/https/native")
  const sources = [
    join(quickjs, "quickjs-amalgam.c"),
    join(native, "sandbox_engine.c"),
    join(native, "windows/engine_host.c"),
    join(native, "windows/confinement.c"),
    join(native, "windows/container.c"),
    join(sqlite.folder, "sqlite3.c"),
    join(native, "process_usage.c"),
    join(native, "sqlite_host.c"),
    join(native, "screen_host.c"),
    join(native, "preview_host.c"),
    join(https, "https_client.c"),
    join(native, "windows/account.c"),
    join(native, "windows/certificate.c"),
    join(native, "windows/dialer.c"),
    join(native, "windows/disk.c"),
    join(native, "windows/links.c"),
    join(native, "windows/machine.c"),
    join(native, "windows/processes.c"),
    join(native, "windows/pipe.c"),
    join(native, "windows/privacy.c"),
    join(native, "windows/pty.c"),
    join(native, "windows/zones.c")
  ]
  const compiler = process.env.BLOOD_CC || "clang"
  const flags = [
    "-O2",
    "-I.",
    "-I" + https,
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
    join(https, "authorities.h"),
    join(https, "windows/curl_once.h")
  ]
  const inputs = [...sources, ...headers].map((file) => readFileSync(file))
  const art = mascotArt(repo) + sandboxPrograms(join(repo, "apps/server-blood"), repo)
  const zones = await windowsZones(output)
  const key = keyOf(art, zones, compiler, JSON.stringify(flags), ...inputs)
  const library = await kept(join(output, "windows", key), async (cwd) => {
    writeFileSync(join(cwd, "resources.c"), art)
    writeFileSync(join(cwd, "zones.inc"), zones)
    const objects = [...sources, "resources.c"].map((source, index) => {
      const object = `${index}.obj`
      execFileSync(compiler, [...flags, "-c", source, "-o", object], { cwd, stdio: "inherit" })
      return object
    })
    execFileSync("llvm-lib", ["/out:codevisor_native.lib", ...objects], { cwd, stdio: "inherit" })
    rmSync(join(cwd, "resources.c"))
    rmSync(join(cwd, "zones.inc"))
    for (const file of objects) rmSync(join(cwd, file))
  })
  dropOthers(library)
  return library
}
