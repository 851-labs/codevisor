import { connectPool, type DatabaseConnection } from "@codevisor/cloud-db"
import { Client } from "pg"
import { inject, onTestFinished } from "vitest"

import { cloudTestTemplate } from "../database-names.ts"

export const freshDatabase = async (): Promise<{ url: string; connection: DatabaseConnection }> => {
  const { adminUrl } = inject("cloudTestDatabase")
  const name = `cloud_node_${crypto.randomUUID().replaceAll("-", "")}`
  const admin = new Client({ connectionString: adminUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${cloudTestTemplate}"`)
  await admin.end()
  const url = adminUrl.replace(/\/postgres$/, `/${name}`)
  const connection = connectPool(url, { max: 2 })
  onTestFinished(() => connection.close())
  return { url, connection }
}
