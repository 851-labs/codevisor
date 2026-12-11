import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { decode, encode } from "@jridgewell/sourcemap-codec"

const mapPath = join(dirname(fileURLToPath(import.meta.url)), "../dist/server.mjs.map")
const map = JSON.parse(readFileSync(mapPath, "utf8"))
const ours = map.sources.map((source) => !source.includes("node_modules/"))
const kept = []
const index = map.sources.map((source, at) => (ours[at] ? kept.push(at) - 1 : -1))

const lines = decode(map.mappings).map((segments) =>
  segments.flatMap((segment) => {
    if (segment.length === 1) return []
    const source = index[segment[1]]
    if (source === -1) return []
    return [[segment[0], source, ...segment.slice(2)]]
  })
)

writeFileSync(
  mapPath,
  JSON.stringify({
    ...map,
    sources: kept.map((at) => map.sources[at]),
    sourcesContent: map.sourcesContent && kept.map((at) => map.sourcesContent[at]),
    mappings: encode(lines)
  })
)
console.log(
  `Kept the source map for ${kept.length} of ${map.sources.length} sources (dependencies dropped)`
)
