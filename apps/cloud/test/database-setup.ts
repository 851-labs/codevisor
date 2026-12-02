import { env } from "cloudflare:test"
import { Client } from "pg"
import { inject } from "vitest"

import { cloudTestTemplate } from "./database-names.ts"
import { useTestDatabase } from "./database-test-support.ts"

const { adminUrl } = inject("cloudTestDatabase")
const name = `cloud_test_${crypto.randomUUID().replaceAll("-", "")}`
const admin = new Client({ connectionString: adminUrl })
admin.on("error", () => undefined)
await admin.connect()
await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${cloudTestTemplate}"`)
await admin.end()

const connectionString = adminUrl.replace(/\/postgres$/, `/${name}`)
Object.assign(env, { CLOUD_DATABASE_URL: connectionString })
useTestDatabase(connectionString)
