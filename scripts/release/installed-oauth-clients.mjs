import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const runtime = process.argv[2]
if (!runtime) throw new Error("Expected the server runtime directory.")

const isInstalledClient = (json) => {
  try {
    const id = JSON.parse(json)?.installed?.client_id
    return typeof id === "string" && id !== ""
  } catch {
    return false
  }
}

for (const provider of ["Linear", "Sentry"]) {
  const variable = "CODEVISOR_" + provider.toUpperCase() + "_OAUTH_CLIENT_JSON"
  const value = process.env[variable]
  if (!value) continue
  if (!isInstalledClient(value)) {
    throw new Error(variable + " isn't a " + provider + " installed-app client")
  }
  const directory = join(runtime, "config")
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, provider.toLowerCase() + "-oauth-client.json"), value, {
    mode: 0o600
  })
}
