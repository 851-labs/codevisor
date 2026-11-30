import { describe, expect, it } from "vitest"

import { postgresClientConfig } from "../scripts/postgres-connection.ts"

describe("postgres connection strings", () => {
  it("accepts PlanetScale's libpq sslrootcert=system and keeps verify-full", () => {
    const planetscale =
      "postgresql://user:pw@host.pg.psdb.cloud:5432/postgres?sslmode=verify-full&sslrootcert=system"

    expect(postgresClientConfig(planetscale)).toEqual({
      connectionString: "postgresql://user:pw@host.pg.psdb.cloud:5432/postgres?sslmode=verify-full"
    })
    expect(postgresClientConfig("postgres://u:p@127.0.0.1:5432/db")).toEqual({
      connectionString: "postgres://u:p@127.0.0.1:5432/db"
    })
  })
})
