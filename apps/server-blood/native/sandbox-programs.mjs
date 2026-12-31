import { join } from "node:path"

import { buildSync } from "esbuild"

const PROGRAMS = ["preparing", "running", "drawing"]
const BYTES_PER_LINE = 64

export function sandboxPrograms(cwd, repo) {
  return PROGRAMS.map((name) => asArray(name, bundled(cwd, repo, name))).join("\n")
}

function bundled(cwd, repo, name) {
  const { outputFiles } = buildSync({
    absWorkingDir: cwd,
    entryPoints: [join(cwd, "sandbox/program", `${name}.mjs`)],
    nodePaths: [join(repo, "packages/automation/node_modules")],
    mainFields: ["module", "main"],
    platform: "neutral",
    format: "iife",
    bundle: true,
    minify: true,
    write: false,
    logLevel: "error"
  })
  return Buffer.from(outputFiles[0].contents)
}

function asArray(name, bytes) {
  const lines = []
  for (let start = 0; start < bytes.length; start += BYTES_PER_LINE) {
    lines.push([...bytes.subarray(start, start + BYTES_PER_LINE)].map(signed).join(","))
  }
  const symbol = `codevisor_sandbox_${name}`
  return `#include <stddef.h>\nconst char ${symbol}[] = {${lines.join(",\n")},0};\nconst size_t ${symbol}_length = ${bytes.length};\n`
}

function signed(byte) {
  return byte > 127 ? byte - 256 : byte
}
