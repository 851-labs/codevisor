import { readFileSync, writeFileSync } from "node:fs"
import { parseArgs } from "node:util"

const { values } = parseArgs({
  options: {
    current: { type: "string" },
    release: { type: "string" },
    "crosses-from": { type: "string" },
    output: { type: "string" }
  }
})
const manifestAt = (path) => JSON.parse(readFileSync(path, "utf8"))
const crossesFrom = Number(values["crosses-from"])
const { next: _, ...last } = manifestAt(values.current)
const release = manifestAt(values.release)

if (!Number.isSafeInteger(crossesFrom) || crossesFrom < 1)
  throw new Error("--crosses-from must be the build of the last TypeScript server")
if (last.buildNumber !== crossesFrom)
  throw new Error(`The feed offers build ${last.buildNumber}, not the last TypeScript server`)
if (!(release.buildNumber > crossesFrom))
  throw new Error(`Build ${release.buildNumber} isn't newer than the last TypeScript server`)

writeFileSync(values.output, JSON.stringify({ ...last, next: { crossesFrom, ...release } }))
