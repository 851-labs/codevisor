import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const RUNTIME_MODULES = ["form-data", "busboy"]

const cloudRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const sandboxes = createRequire(join(cloudRoot, "../../packages/sandboxes/package.json"))
const sdk = createRequire(sandboxes.resolve("@daytona/sdk"))

for (const name of RUNTIME_MODULES) {
  const target = join(cloudRoot, "dist/node_modules", name)
  mkdirSync(target, { recursive: true })
  const built = spawnSync(
    "bun",
    [
      "build",
      sdk.resolve(name),
      "--target",
      "node",
      "--format",
      "cjs",
      "--outfile",
      join(target, "index.cjs")
    ],
    { stdio: "inherit" }
  )
  if (built.status !== 0) throw new Error(`Bundling ${name} for the Daytona SDK failed`)
  writeFileSync(join(target, "package.json"), JSON.stringify({ name, main: "index.cjs" }))
}
