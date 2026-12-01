import { connectDatabase } from "@codevisor/cloud-db"
import { RealtimeClient, realtimeSigner } from "@codevisor/cloud-realtime"

import { untilDeployed } from "../src/deployed-transport.ts"
import { importLegacyDirectory } from "../src/realtime-import.ts"

const required = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value === "") {
    console.error(`${name} is not set; refusing to guess where to import from or to.`)
    process.exit(1)
  }
  return value
}

const database = connectDatabase(required("CLOUD_DATABASE_URL"))
const signer = realtimeSigner(required("REALTIME_SIGNING_KEY"))
const realtime = new RealtimeClient({
  baseUrl: required("REALTIME_URL"),
  transport: untilDeployed((request) => fetch(request)),
  token: signer.internalToken
})
try {
  const imported = await importLegacyDirectory(database.db, realtime)
  console.log(`Realtime directory import: ${JSON.stringify(imported)}`)
} finally {
  await database.close()
}
