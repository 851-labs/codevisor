import { fileURLToPath } from "node:url"

import { packageSources } from "../package-sources.mjs"

const here = (name) => fileURLToPath(new URL(name, import.meta.url))
const bridge = here("create-service.ts")
const memory = here("better-sqlite3.ts")
const database = fileURLToPath(new URL("../../../packages/db", import.meta.url))

const resolvedForBridge = (context, source) => {
  if (source.startsWith(".")) return null
  return context.resolve(source, `${database}/src/create-service.ts`, { skipSelf: true })
}

const bridged = {
  name: "blood-database-desk",
  enforce: "pre",
  resolveId(source, importer) {
    if (importer === undefined || importer === memory) return null
    if (source === "better-sqlite3") return memory
    if (importer === bridge) return resolvedForBridge(this, source)
    if (source === "./create-service.js" && importer.startsWith(`${database}/src/`)) return bridge
    return null
  }
}

export default {
  root: database,
  plugins: [bridged],
  resolve: packageSources,
  test: { testTimeout: 30_000, include: ["src/**/*.test.ts"], maxWorkers: 6 }
}
