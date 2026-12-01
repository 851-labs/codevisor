import { readFile } from "node:fs/promises"
import path from "node:path"

const placeholderId = /^0+$/
const hyperdriveId = /^[0-9a-f]{32}$/

const problems = async (): Promise<Array<string>> => {
  const found = []
  if (!process.env.CLOUD_DATABASE_URL)
    found.push(
      "The CLOUD_DATABASE_MIGRATION_URL secret isn't set: create the PlanetScale database and its migration role, then add the secret."
    )
  if (!process.env.REALTIME_SIGNING_KEY)
    found.push(
      "The REALTIME_SIGNING_KEY secret isn't set: generate it with `bun run --cwd apps/cloud realtime:keygen` and add it as an Actions secret."
    )
  const id = await configuredHyperdriveId()
  if (id === undefined || !hyperdriveId.test(id) || placeholderId.test(id))
    found.push(
      `wrangler.jsonc has no real Hyperdrive config id (found ${JSON.stringify(id)}): create it with --caching-disabled and put its id in wrangler.jsonc.`
    )
  return found
}

const configuredHyperdriveId = async (): Promise<string | undefined> => {
  const config: unknown = JSON.parse(
    await readFile(path.join(import.meta.dirname, "..", "wrangler.jsonc"), "utf8")
  )
  if (typeof config !== "object" || config === null || !("hyperdrive" in config)) return undefined
  const [binding]: Array<unknown> = Array.isArray(config.hyperdrive) ? config.hyperdrive : []
  if (typeof binding !== "object" || binding === null || !("id" in binding)) return undefined
  return typeof binding.id === "string" ? binding.id : undefined
}

const found = await problems()
for (const problem of found) console.error(`::error::${problem}`)
if (found.length > 0) {
  console.error("The cloud can't deploy until it is set up; nothing was migrated or deployed.")
  process.exit(1)
}
console.log("The cloud database, Hyperdrive config and realtime signing key are set up.")
