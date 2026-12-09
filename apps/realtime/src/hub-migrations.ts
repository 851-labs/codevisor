import { HUB_MIGRATIONS } from "./hub-schema.js"

const VERSION_KEY = "schema_version"

export const migrateHubStorage = (
  storage: DurableObjectStorage,
  migrations: readonly string[] = HUB_MIGRATIONS
): void => {
  const applied = storage.kv.get<number>(VERSION_KEY) ?? 0
  for (let step = applied; step < migrations.length; step += 1) {
    storage.transactionSync(() => {
      storage.sql.exec(migrations[step]!)
      storage.kv.put(VERSION_KEY, step + 1)
    })
  }
}
