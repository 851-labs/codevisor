import { execFileSync } from "node:child_process"
import { join } from "node:path"

import { PROGRAM, buildBrowser } from "./program.mjs"

const ARCHIVES = {
  x64: { platform: "linux64", sha1: "693b94f7580ad2efbc41cb21069a623a838be72d" },
  arm64: { platform: "linuxarm64", sha1: "7ac81da3c66781dae9f71691ac2afdcfc51f12d1" }
}
const PARTS = new Set(["chrome-sandbox", "libEGL.so", "libGLESv2.so", "libcef.so", "v8_context_snapshot.bin"])

const archive = ARCHIVES[process.arch]
if (process.platform !== "linux" || archive === undefined) throw new Error("This builds the browser for Linux on Linux")
await buildBrowser({
  system: "linux",
  archive,
  tools: { curl: "curl", tar: "tar" },
  prepare: (chromium) => execFileSync("strip", ["--strip-unneeded", join(chromium, "Release/libcef.so")], { stdio: "inherit" }),
  isPart: (name) => PARTS.has(name),
  compile
})

function compile({ chromium, output, sources }) {
  const flags = ["-std=c23", "-O2", "-Wall", "-Werror", "-D_GNU_SOURCE", `-I${chromium}`]
  const linked = [`-L${join(chromium, "Release")}`, "-lcef", "-lm", "-lpthread", "-Wl,-rpath,$ORIGIN", "-s"]
  execFileSync(process.env.BLOOD_CC, [...flags, ...sources, "-o", join(output, PROGRAM), ...linked], { stdio: "inherit" })
}
