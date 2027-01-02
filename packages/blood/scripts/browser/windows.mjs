import { execFileSync } from "node:child_process"
import { copyFileSync, rmSync } from "node:fs"
import { join } from "node:path"

import { PROGRAM, buildBrowser } from "./program.mjs"

const ARCHIVES = {
  x64: { platform: "windows64", sha1: "303b58a428888c226e34ab329d412f9ac1a0c22c", target: "x86_64-pc-windows-msvc" },
  arm64: { platform: "windowsarm64", sha1: "af10614806a1a7b5a4cf63b14e9d6fe4c54454a9", target: "aarch64-pc-windows-msvc" }
}
const LIBRARIES = ["user32", "gdi32", "ole32", "shell32", "windowscodecs", "uuid", "advapi32", "delayimp"]

const archive = ARCHIVES[process.env.CODEVISOR_BUILD_ARCH ?? process.arch]
if (process.platform !== "win32" || archive === undefined) throw new Error("This builds the browser for Windows on Windows")
await buildBrowser({
  system: "windows",
  archive,
  tools: { curl: "curl.exe", tar: `${process.env.SystemRoot}\\System32\\tar.exe` },
  isPart: (name) => /\.(dll|bin|json)$/.test(name),
  compile,
  finish: ({ chromium, output }) => copyFileSync(join(chromium, "Release/bootstrap.exe"), join(output, `${PROGRAM}.exe`))
})

function compile({ chromium, output, sources }) {
  const library = join(output, `${PROGRAM}.dll`)
  const flags = [`--target=${archive.target}`, "-std=c23", "-O2", "-fms-runtime-lib=static", "-Wall", "-Werror", "-D_CRT_SECURE_NO_WARNINGS", `-I${chromium}`]
  const linked = [join(chromium, "Release/libcef.lib"), ...LIBRARIES.map((name) => `-l${name}`), "-Xlinker", "-delayload:libcef.dll"]
  execFileSync(process.env.BLOOD_CC ?? "clang", [...flags, "-shared", ...sources, "-o", library, ...linked], { stdio: "inherit" })
  for (const ending of ["lib", "exp"]) rmSync(join(output, `${PROGRAM}.${ending}`), { force: true })
}
