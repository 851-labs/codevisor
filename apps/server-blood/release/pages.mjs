import { chmodSync, copyFileSync, cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative } from "node:path"

const MOST_MEMORY_MB = 192
const PAPER_PARTS = [
  "package.json",
  "LICENSE",
  "legacy/build/pdf.mjs",
  "legacy/build/pdf.worker.mjs",
  "standard_fonts",
  "wasm"
]
const LAUNCHER = `#!/bin/sh
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$here/../../bin/node" --max-old-space-size=${MOST_MEMORY_MB} "$here/draw-page.mjs" "$@"
`

export function stagePageTool(repo, server, root) {
  const windows = process.platform === "win32"
  const folder = join(root, windows ? "runtime/draw-page" : "libexec/draw-page")
  const paper = packageFolder(join(repo, "packages/files"), "pdfjs-dist/package.json")
  const canvas = packageFolder(join(repo, "packages/files"), "@napi-rs/canvas")
  const drawing = windows
    ? `@napi-rs/canvas-win32-${process.arch}-msvc`
    : `@napi-rs/canvas-linux-${process.arch}-gnu`
  const engine = packageFolder(canvas, drawing)

  mkdirSync(folder, { recursive: true })
  copyFileSync(join(server, "previews/pages/draw-page.mjs"), join(folder, "draw-page.mjs"))
  if (!windows) {
    writeFileSync(join(folder, "draw-page"), LAUNCHER)
    chmodSync(join(folder, "draw-page"), 0o755)
  }
  for (const part of PAPER_PARTS) addPackage(join(paper, part), folder, join("pdfjs-dist", part))
  addPackage(canvas, folder, "@napi-rs/canvas")
  addPackage(engine, folder, drawing)
  return [paper, canvas, engine].map((used) => relative(repo, join(used, "package.json")))
}

function packageFolder(from, name) {
  return dirname(realpathSync(createRequire(join(from, "package.json")).resolve(name)))
}

function addPackage(source, folder, name) {
  cpSync(source, join(folder, "node_modules", name), { recursive: true })
}
