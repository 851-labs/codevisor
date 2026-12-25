import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { build } from "esbuild"

const notices = new URL(
  "../../../../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/ModelViewer/ThirdPartyNotices.txt",
  import.meta.url
)

await build({
  banner: { js: JSON.stringify(readFileSync(notices, "utf8")) + ";" },
  entryPoints: [fileURLToPath(new URL("stage.js", import.meta.url))],
  nodePaths: [
    fileURLToPath(new URL("../../../../../../packages/model-viewer/node_modules/", import.meta.url))
  ],
  bundle: true,
  format: "iife",
  minify: true,
  legalComments: "inline",
  outfile: process.argv[2]
})
