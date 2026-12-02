const required: ReadonlyArray<readonly [string, string]> = [
  [
    "CLOUD_DATABASE_URL",
    "The CLOUD_DATABASE_MIGRATION_URL secret isn't set: create the PlanetScale migration role, then add the secret."
  ],
  [
    "REALTIME_SIGNING_KEY",
    "The REALTIME_SIGNING_KEY secret isn't set: generate it with `bun run --cwd apps/cloud realtime:keygen` and add it as an Actions secret."
  ]
]

const problems = required.filter(([name]) => !process.env[name]).map(([, problem]) => problem)
for (const problem of problems) console.error(`::error::${problem}`)
if (problems.length > 0) {
  console.error("The cloud can't deploy until it is set up; nothing was migrated or deployed.")
  process.exit(1)
}
console.log("The cloud database and realtime signing key are set up.")
