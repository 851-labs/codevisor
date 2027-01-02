import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))

const filesIn = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
    .map((entry) => join(entry.parentPath, entry.name))

const generators = filesIn(here).filter((path) =>
  /[\\/]generate[-\w]*\.mjs$/.test(relative(here, path))
)

const contentsOf = (folders) =>
  new Map(folders.flatMap(filesIn).map((path) => [path, readFileSync(path, "utf8")]))

const onlyChecks = process.argv.includes("--check")

const run = (generator) => {
  const { status } = spawnSync(process.execPath, [generator], {
    cwd: dirname(generator),
    stdio: ["ignore", onlyChecks ? "ignore" : "inherit", "inherit"]
  })
  if (status !== 0) throw new Error(`${relative(here, generator)} failed`)
}

const folders = generators.map((generator) => dirname(generator))
const before = contentsOf(folders)
for (const generator of generators) run(generator)

const changed = [...contentsOf(folders)].filter(([path, text]) => before.get(path) !== text)
const names = changed.map(([path]) => relative(here, path)).join(", ")
if (onlyChecks) {
  for (const [path] of changed) writeFileSync(path, before.get(path) ?? "")
  if (changed.length > 0) {
    console.error(
      `Outdated in apps/server-blood: ${names}. Run: node apps/server-blood/generate.mjs`
    )
    process.exitCode = 1
  }
} else {
  console.log(changed.length === 0 ? "Everything was up to date" : `Wrote ${names}`)
}
