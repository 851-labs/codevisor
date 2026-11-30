import { migrateDatabase } from "./migrate-database.ts"

const connectionString = process.env.CLOUD_DATABASE_URL
if (connectionString === undefined || connectionString === "") {
  console.error("CLOUD_DATABASE_URL is not set; refusing to guess which database to migrate.")
  process.exit(1)
}

const started = performance.now()
await migrateDatabase(connectionString)
console.log(`Cloud database migrated in ${Math.round(performance.now() - started)}ms`)
