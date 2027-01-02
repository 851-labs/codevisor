import { copyFileSync, mkdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { buildSync } from "esbuild"

export const VIEWER = "model-viewer"
const root = join(import.meta.dirname, "../../../..")
const page = join(root, "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/ModelViewer")

export function layModelViewer(parent) {
  const folder = join(parent, VIEWER)
  mkdirSync(folder, { recursive: true })
  buildSync({
    entryPoints: [join(root, "packages/model-viewer/src/viewer.ts")],
    bundle: true,
    minify: true,
    format: "esm",
    logLevel: "warning",
    outfile: join(folder, "viewer.js")
  })
  for (const name of ["index.html", "ThirdPartyNotices.txt"]) copyFileSync(join(page, name), join(folder, name))
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) layModelViewer(process.argv[2])
