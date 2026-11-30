import type { ClientConfig } from "pg"

export const postgresClientConfig = (connectionString: string): ClientConfig => {
  const url = new URL(connectionString)
  if (url.searchParams.get("sslrootcert") !== "system") return { connectionString }

  url.searchParams.delete("sslrootcert")
  return { connectionString: url.toString() }
}
